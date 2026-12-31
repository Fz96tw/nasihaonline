import { Resend, type CreateEmailOptions, type CreateEmailResponse } from "resend";
import { db } from "@/lib/db";
import { Role, Tier, ContactService, DonationFrequency } from "@/lib/generated/prisma/enums";
import type { MembershipApplicationModel } from "@/lib/generated/prisma/models/MembershipApplication";
import type { DonationModel } from "@/lib/generated/prisma/models/Donation";
import { TIER_LABELS } from "@/lib/validation/application-review";
import { CONTACT_SERVICE_LABELS } from "@/lib/validation/contact";
import { HOW_HEARD_LABELS } from "@/lib/validation/application";
import { formatEventDateTime } from "@/lib/format-date";

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM_EMAIL = process.env.RESEND_FROM_EMAIL ?? "NASIHA <no-reply@mail.nasihaforyou.org>";
const CONTACT_EMAIL = process.env.CONTACT_INBOX_EMAIL ?? "info@nasihaforyou.org";
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "";

// Set only on the test.nasihaforyou.org deployment (homelab/.env) — the VPS
// deployment leaves this unset. Both share the same Clerk project and
// Resend sender, so without a flag a real member has no way to tell a
// test-triggered email from a real one.
const IS_TEST_ENVIRONMENT = process.env.IS_TEST_ENVIRONMENT === "true";

const TEST_BANNER_TEXT =
  "*** TEST ENVIRONMENT — sent from NASIHA's test system, not the live site. Do not act on this as a real member/donor communication. ***\n\n";
const TEST_BANNER_HTML =
  `<div style="background:#fef3c7;border:1px solid #f59e0b;color:#92400e;padding:12px 16px;margin-bottom:16px;border-radius:6px;font-family:sans-serif;font-size:14px;"><strong>TEST ENVIRONMENT</strong> — sent from NASIHA's test system, not the live site. Do not act on this as a real member/donor communication.</div>`;

function extractAddress(recipient: string): string {
  // Resend accepts either a bare address or "Name <email@domain>".
  return (recipient.match(/<(.+)>/)?.[1] ?? recipient).toLowerCase();
}

/** The address calendar clients see as an invite's organizer — same one every NASIHA email is sent from. */
export const ICS_ORGANIZER_EMAIL = extractAddress(FROM_EMAIL);

/**
 * A calendar invite/update/cancel attached to one of our own emails (in place
 * of the Google Calendar invite Google itself used to send). `method` is
 * stamped into the Content-Type so Gmail/Outlook treat it as an invite
 * update rather than a loose file.
 */
export type IcsAttachment = { content: string; filename: string; method: "REQUEST" | "CANCEL" };

function toEmailAttachment(ics: IcsAttachment) {
  return {
    filename: ics.filename,
    content: Buffer.from(ics.content, "utf-8"),
    contentType: `text/calendar; method=${ics.method}; charset=UTF-8`,
  };
}

/**
 * test.nasihaforyou.org is only ever used by admins, but shares its Clerk
 * project/DB shape with real members — a test action (e.g. approving a
 * test application) would otherwise still email the real person. Anyone
 * not resolving to an admin User row (including addresses with no User row
 * at all, like an unregistered applicant) is treated as non-admin.
 */
async function allRecipientsAreAdmins(to: CreateEmailOptions["to"]): Promise<boolean> {
  const addresses = (Array.isArray(to) ? to : [to]).map(extractAddress);
  const admins = await db.user.findMany({
    where: { email: { in: addresses }, role: Role.admin },
    select: { email: true },
  });
  const adminAddresses = new Set(admins.map((admin) => admin.email.toLowerCase()));
  return addresses.every((address) => adminAddresses.has(address));
}

/**
 * Every outbound email goes through here instead of resend.emails.send
 * directly, so IS_TEST_ENVIRONMENT can flag/gate the message without
 * threading the check through each send function below. Callers already
 * guard on `resend` being non-null before calling this.
 */
async function sendEmail(params: CreateEmailOptions): Promise<CreateEmailResponse> {
  if (!IS_TEST_ENVIRONMENT) return resend!.emails.send(params);

  if (!(await allRecipientsAreAdmins(params.to))) {
    console.warn(
      `[email] IS_TEST_ENVIRONMENT — skipping send to non-admin recipient(s): ${JSON.stringify(params.to)}`,
    );
    return { data: { id: "skipped-non-admin-test-recipient" }, error: null, headers: null };
  }

  return resend!.emails.send({
    ...params,
    subject: `[TEST] ${params.subject}`,
    text: params.text ? TEST_BANNER_TEXT + params.text : params.text,
    html: params.html ? TEST_BANNER_HTML + params.html : params.html,
  } as CreateEmailOptions);
}

/**
 * Best-effort: a failed/unconfigured email send must not fail application
 * submission, since the MembershipApplication record is already persisted
 * by the time this runs. Logs instead of throwing.
 */
function formatApplicationSummary(application: MembershipApplicationModel): string {
  const lines: Array<[string, string]> = [
    ["Name", `${application.firstName} ${application.lastName}`],
    ["Email", application.email],
    ["Professional title / occupation", application.professionalTitle || ""],
    ["LinkedIn", application.linkedinUrl || ""],
    ["Requested tier", application.requestedTier ? TIER_LABELS[application.requestedTier] : ""],
    ["Country / region", application.countryRegion],
    [
      "How did you hear about NASIHA?",
      application.howHeardSource
        ? [HOW_HEARD_LABELS[application.howHeardSource], application.howHeardMemberName, application.howHeardOtherDetail]
            .filter(Boolean)
            .join(" — ")
        : "",
    ],
    ["Email updates opt-in", application.emailUpdatesOptIn ? "Yes" : "No"],
  ];

  // sourcedFromDonation applications (lib/friend-application.ts) never
  // collect most of these fields, so a blank line for each would just be
  // noise in that donor's copy — skipped here rather than shown as "—".
  return lines
    .filter(([, value]) => value.trim() !== "")
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

export async function sendApplicationConfirmationEmail(application: MembershipApplicationModel) {
  const to = application.email;
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping confirmation email to ${to}`);
    return;
  }

  const intro = application.sourcedFromDonation
    ? "Thank you for your donation to NASIHA. Because you checked \"Also apply to become a Friend of NASIHA,\" that membership application was submitted automatically along with it."
    : "Thank you for applying to NASIHA.";

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: "Your NASIHA membership application was received",
      text: `Hi ${application.firstName},\n\n${intro} The Board will review your application and be in touch within 7 days.\n\n— The NASIHA Team\n\n---\nA copy of your submitted application:\n\n${formatApplicationSummary(application)}`,
    });
  } catch (error) {
    console.error("[email] Failed to send application confirmation email", error);
  }
}

/**
 * Sent by the Stripe webhook right after a Donation row is created
 * (app/api/webhooks/stripe/route.ts) — the donor's only receipt that a
 * *donation*, specifically, went through. Separate from (and sent in
 * addition to, when applicable) sendApplicationConfirmationEmail: a donor
 * who also checks "Also apply to become a Friend of NASIHA" is doing two
 * distinct things in one click (PRD §4.14) and should get a confirmation
 * for each, since neither email mentions the other action.
 */
function formatDonationAmount(donation: DonationModel): string {
  return (donation.amountCents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: donation.currency.toUpperCase(),
  });
}

export async function sendDonationConfirmationEmail(donation: DonationModel) {
  const to = donation.donorEmail;
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping donation confirmation email to ${to}`);
    return;
  }

  const amount = formatDonationAmount(donation);
  const cadence = donation.frequency === DonationFrequency.recurring ? "monthly, recurring" : "one-time";

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: "Thank you for your donation to NASIHA",
      text: `Hi ${donation.donorName},\n\nThank you for your ${cadence} donation of ${amount} to NASIHA. Donations fund the day-to-day costs of keeping NASIHA free and open to every member — hosting and platform infrastructure, live events, and community programs like mentorship, peer review, and outreach to bring in new contributors. We maintain transparent financial records and operate within a budget approved by our Board of Directors, so every gift goes directly toward strengthening the community.\n\nNASIHA is a registered 501(c)(3) nonprofit organization, and your donation is tax-deductible to the fullest extent allowed by law. You'll receive a receipt from Stripe for your records.${donation.note ? `\n\nYour note: "${donation.note}"` : ""}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send donation confirmation email", error);
  }
}

/**
 * Fires for every successful donation charge — including each month of a
 * recurring subscription, not just first-time donors — so the treasurer
 * has real-time visibility instead of relying on someone checking
 * /admin/donations. One email to every admin, same pattern as
 * sendCalendarIntegrationAlertEmail.
 */
export async function sendDonationAdminAlertEmail(
  admins: { email: string; name: string | null }[],
  donation: DonationModel,
) {
  if (!resend || admins.length === 0) return;

  const amount = formatDonationAmount(donation);
  const cadence = donation.frequency === DonationFrequency.recurring ? "Recurring (monthly)" : "One-time";
  const donationsUrl = `${APP_URL}/admin/donations`;

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to: admins.map((admin) => admin.email),
      subject: `[NASIHA] New donation received — ${amount}`,
      text: `${donation.donorName} <${donation.donorEmail}> just donated ${amount} (${cadence}).\n\nPublic recognition consent: ${donation.recognitionConsent ? "Yes" : "No"}${donation.note ? `\nNote: "${donation.note}"` : ""}\n\nView all donations: ${donationsUrl}`,
    });
  } catch (error) {
    console.error("[email] Failed to send donation admin alert email", error);
  }
}

export type SendResult = { ok: true } | { ok: false; error: string };

/**
 * Sent by the admin approve action once provisionMemberAccount() has
 * created the Clerk invitation. Best-effort, same as above: a failed send
 * must not undo the approval, which has already happened by this point.
 * Callers surface the returned status to the admin rather than treating a
 * resolved promise as success — the Resend SDK resolves normally with an
 * `error` field on API-level failures (bad recipient, etc.) instead of
 * throwing, so that has to be checked explicitly.
 *
 * inviteUrl is the accept-invite link from Clerk's invitation response.
 * provisionMemberAccount() creates that invitation with notify: false, so
 * Clerk never sends its own email for it (those count against Clerk's
 * dev-instance monthly email cap) — this welcome email is the only place
 * the applicant receives the link to set up their account.
 */
export async function sendWelcomeEmail(
  to: string,
  firstName: string,
  tier: Tier,
  inviteUrl: string,
): Promise<SendResult> {
  if (!resend) {
    const error = "RESEND_API_KEY not set";
    console.warn(`[email] ${error} — skipping welcome email to ${to}`);
    return { ok: false, error };
  }

  const safeFirstName = escapeHtml(firstName);
  const safeTierLabel = escapeHtml(TIER_LABELS[tier]);

  try {
    const { error } = await sendEmail({
      from: FROM_EMAIL,
      to,
      bcc: "nasihaforyou@gmail.com",
      subject: "Welcome to NASIHA!",
      text: `Hi ${firstName},\n\nYour NASIHA membership application has been approved, and you've been welcomed as a(n) ${TIER_LABELS[tier]}. Set up your account and log in here:\n\n${inviteUrl}\n\nIf you've received this email more than once, only the link in the most recent one still works — earlier links are no longer valid.\n\n— The NASIHA Team`,
      html: `<div>
        <p>Hi ${safeFirstName},</p>
        <p>Your NASIHA membership application has been approved, and you've been welcomed as a(n) ${safeTierLabel}.</p>
        <p>
          <a href="${inviteUrl}" style="display:inline-block;padding:12px 24px;background-color:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">Set up your account</a>
        </p>
        <p>If the button doesn't work, copy and paste this link into your browser:<br><a href="${inviteUrl}">${inviteUrl}</a></p>
        <p>If you've received this email more than once, only the link in the most recent one still works — earlier links are no longer valid.</p>
        <p>— The NASIHA Team</p>
      </div>`,
    });
    if (error) {
      console.error("[email] Failed to send welcome email", error);
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (error) {
    console.error("[email] Failed to send welcome email", error);
    return { ok: false, error: error instanceof Error ? error.message : "Unknown error" };
  }
}

/**
 * Sent right after an anonymous visitor registers for an `open` event via
 * the public /events page. Best-effort, same as above: the EventRegistration
 * row is already persisted by the time this runs, so a failed/unconfigured
 * send must not surface as an error to the visitor. Unlike the public
 * listing itself (which never shows meetingUrl, per Event's schema
 * comment), this email does include it — registering is the visitor's one
 * deliberate signal of intent to attend, so withholding the join link past
 * that point serves no purpose. meetingUrl can still be null (a manually
 * entered event without one), hence the fallback line below. Also pitches
 * membership per PRD §4.6's stated purpose for EventRegistration: building
 * a list of engaged non-members for membership-campaign outreach. Carries
 * a `.ics` attachment (built by the caller via buildEventIcs), same
 * calendar-invite treatment as sendRsvpConfirmationEmail's member-facing
 * counterpart — a registered guest gets the event on their own calendar
 * too, not just the in-app link.
 */
export async function sendEventRegistrationConfirmationEmail(
  to: string,
  name: string,
  event: {
    id: string;
    registrationId: string;
    title: string;
    startsAt: Date;
    timezone: string | null;
    meetingUrl: string | null;
    livekitRoomName: string | null;
    icsContent: string;
    icsFilename: string;
  },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping event registration email to ${to}`);
    return;
  }

  const when = formatEventDateTime(event.startsAt, event.timezone);

  // Links to the in-app waiting-room page rather than the raw meeting URL
  // (meeting-join-experience) — same underlying access (open events stay
  // unauthenticated-readable there), but now with a countdown/host-message
  // instead of dropping straight into the video call's own lobby. The
  // waiting-room page itself resolves a pasted link vs Nasiha Conference
  // (LiveKit), so this line stays platform-agnostic rather than naming one.
  // Checks both meetingUrl and livekitRoomName (not meetingUrl alone) —
  // the attached .ics's own LOCATION field (buildEventIcs) already resolves
  // a join link the same way, so a LiveKit-backed event's link showing up
  // there while this text still said "we'll share details later" would be
  // a contradiction the recipient could actually see.
  // `?rid=` is now required, not just a display nicety — getEventMeetingStatus
  // rejects an anonymous caller without a valid one (registration-required
  // anonymous join). It also resolves this guest's registered name/email
  // into the meeting display instead of a bare "Guest".
  const joinUrl = event.meetingUrl || event.livekitRoomName
    ? `${APP_URL}/meet/event/${event.id}?rid=${encodeURIComponent(event.registrationId)}`
    : null;
  const joinLine = joinUrl
    ? `Use this link to join the meeting at the scheduled time:\n${joinUrl}`
    : "We'll share the joining details closer to the event.";

  const membershipPitch =
    "NASIHA is a free community of professionals, students, and teachers dedicated to reciprocal knowledge exchange — no fees, just knowledge. Members get full access to the Knowledge Library, Forums, and every live event like this one right on their calendar, plus the ability to connect directly with other members. If that sounds like you, membership is free to apply for: " +
    `${APP_URL}/join`;

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `You're registered: ${event.title}`,
      text: `Hi ${name},\n\nYou're registered for "${event.title}" on ${when}. We've attached a calendar invite so it's on your calendar.\n\n${joinLine}\n\n${membershipPitch}\n\n— The NASIHA Team`,
      attachments: [
        {
          filename: event.icsFilename,
          content: Buffer.from(event.icsContent, "utf-8"),
          contentType: "text/calendar",
        },
      ],
    });
  } catch (error) {
    console.error("[email] Failed to send event registration confirmation email", error);
  }
}

/**
 * A host's in-app invitation of a non-member to an `open` event
 * (lib/event-guest-invites-server.ts). Unlike the best-effort emails above
 * it reports success, because the host's invite list needs to say which
 * addresses actually went out.
 *
 * The host is BCC'd (so they keep a copy without the guest seeing their
 * address in a CC line) and set as `replyTo` so a guest's reply reaches the
 * person who invited them rather than the no-reply sender. The BCC'd copy
 * carries the guest's personal `?rid=` join link — a working credential in
 * the host's own mailbox, which is the accepted trade-off for the copy.
 * `note` is the host's free text and is escaped; the host's address is only
 * ever used in the BCC/replyTo headers, never in the body.
 */
export async function sendEventGuestInviteEmail(params: {
  to: string;
  hostName: string;
  hostEmail: string;
  note: string | null;
  /** Host ticked "Also invite them to join NASIHA" (and the guest isn't already a member/applicant) — their /join?gi= link. */
  joinInviteUrl?: string | null;
  event: {
    id: string;
    registrationId: string;
    title: string;
    startsAt: Date;
    timezone: string | null;
    meetingUrl: string | null;
    livekitRoomName: string | null;
    /** iTIP REQUEST invite for this guest; null when Google Calendar already invites them (a Meet-backed private event) — attaching ours too would put two entries on their calendar. */
    ics: IcsAttachment | null;
  };
}): Promise<SendResult> {
  const { to, hostName, hostEmail, note, event, joinInviteUrl } = params;
  const joinInviteText = joinInviteUrl
    ? `\n\n${hostName} also thinks you'd be a good fit for NASIHA, a member-driven community for sharing knowledge and peer feedback. If you're interested, you can apply here:\n${joinInviteUrl}`
    : "";
  const joinInviteHtml = joinInviteUrl
    ? `<p>${escapeHtml(hostName)} also thinks you'd be a good fit for NASIHA, a member-driven community for sharing knowledge and peer feedback. If you're interested, <a href="${joinInviteUrl}">apply to join here</a>.</p>`
    : "";
  const calendarLine = event.ics
    ? "We've attached a calendar invite so it's on your calendar."
    : "You'll also get a calendar invitation from Google Calendar.";
  if (!resend) {
    const error = "RESEND_API_KEY not set";
    console.warn(`[email] ${error} — skipping guest invite email to ${to}`);
    return { ok: false, error };
  }

  const when = formatEventDateTime(event.startsAt, event.timezone);
  const joinUrl = event.meetingUrl || event.livekitRoomName
    ? `${APP_URL}/meet/event/${event.id}?rid=${encodeURIComponent(event.registrationId)}`
    : null;
  const joinLine = joinUrl
    ? `Use this link to join the meeting at the scheduled time:\n${joinUrl}`
    : "We'll share the joining details closer to the event.";

  // The public details page (description, host, hero image) — the join
  // link above only drops the guest into the meeting room itself.
  const detailsUrl = `${APP_URL}/events/${event.id}`;

  const safeHost = escapeHtml(hostName);
  const safeTitle = escapeHtml(event.title);
  const safeWhen = escapeHtml(when);
  const noteText = note ? `\n\n${hostName} says:\n"${note}"` : "";
  const noteHtml = note
    ? `<blockquote style="margin:16px 0;padding:8px 16px;border-left:3px solid #d4d4d8;color:#3f3f46;white-space:pre-wrap">${escapeHtml(note)}</blockquote>`
    : "";

  try {
    const { error } = await sendEmail({
      from: FROM_EMAIL,
      to,
      bcc: hostEmail,
      replyTo: hostEmail,
      subject: `${hostName} invited you: ${event.title}`,
      text: `${hostName} has invited you to "${event.title}" on ${when}, a NASIHA community event.${noteText}\n\nEvent details:\n${detailsUrl}\n\n${calendarLine}\n\n${joinLine}\n\nThis link is personal to you — please don't forward it. You can reply to this email to reach ${hostName}.${joinInviteText}\n\n— The NASIHA Team`,
      html: `<div>
        <p>${safeHost} has invited you to <strong>${safeTitle}</strong> on ${safeWhen}, a NASIHA community event.</p>
        ${noteHtml}
        <p><a href="${detailsUrl}">View event details</a></p>
        <p>${calendarLine}</p>
        ${
          joinUrl
            ? `<p><a href="${joinUrl}" style="display:inline-block;padding:12px 24px;background-color:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">Join the meeting</a></p>
        <p>If the button doesn't work, copy and paste this link into your browser:<br><a href="${joinUrl}">${joinUrl}</a></p>`
            : "<p>We'll share the joining details closer to the event.</p>"
        }
        <p>This link is personal to you — please don't forward it. You can reply to this email to reach ${safeHost}.</p>
        ${joinInviteHtml}
        <p>— The NASIHA Team</p>
      </div>`,
      attachments: event.ics ? [toEmailAttachment(event.ics)] : undefined,
    });
    if (error) {
      console.error("[email] Resend rejected guest invite email", error);
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (error) {
    console.error("[email] Failed to send guest invite email", error);
    return { ok: false, error: error instanceof Error ? error.message : "Send failed" };
  }
}

/**
 * Sent to every anonymous (non-member) EventRegistration guest when the
 * host/admin resends notifications for an `open`, community-visibility
 * event (lib/events-server.ts's resendEventNotifications) — the guest
 * counterpart to sendEventAnnouncementEmail's member-facing reminder.
 * Guests have no User account and thus no bell notification, so this is
 * their only reminder channel; no membership pitch here (unlike the
 * registration-confirmation email above) since a reminder isn't the moment
 * for that pitch.
 *
 * Carries the same meetingUrl/livekitRoomName-aware join link as
 * sendEventRegistrationConfirmationEmail, resolved fresh at send time
 * rather than reusing whatever link (if any) was live when the guest first
 * registered — this is the only channel that ever hands a guest a join
 * link at all (the public /events/[id] page this email's `link` points to
 * deliberately never exposes meetingUrl, see getPublicEventById), so a
 * resend fired after the organizer adds/changes the link is how a guest
 * who registered before that actually finds out. Best-effort, same
 * rationale as every other function here.
 */
export async function sendEventRegistrationReminderEmail(
  to: string,
  name: string,
  event: {
    id: string;
    registrationId: string;
    title: string;
    description: string | null;
    startsAt: Date;
    timezone: string | null;
    meetingUrl: string | null;
    livekitRoomName: string | null;
    link: string;
  },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping event registration reminder email to ${to}`);
    return;
  }

  const when = formatEventDateTime(event.startsAt, event.timezone);
  const description = event.description?.trim() || null;
  const safeDescription = description ? escapeHtml(description).replace(/\n/g, "<br>") : "";
  // `?rid=` — same guest-identity linkage as sendEventRegistrationConfirmationEmail above.
  const joinUrl = event.meetingUrl || event.livekitRoomName
    ? `${APP_URL}/meet/event/${event.id}?rid=${encodeURIComponent(event.registrationId)}`
    : null;
  const joinLine = joinUrl
    ? `Use this link to join the meeting at the scheduled time:\n${joinUrl}`
    : "We'll share the joining details closer to the event.";

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `Reminder: ${event.title}`,
      text: `Hi ${name},\n\nJust a reminder that you're registered for "${event.title}" on ${when}.${
        description ? `\n\n${description}` : ""
      }\n\n${joinLine}\n\nEvent details: ${event.link}\n\n— The NASIHA Team`,
      html: `<div><h1>${escapeHtml(event.title)}</h1><p>Just a reminder that you're registered for this event on ${escapeHtml(when)}.</p>${
        safeDescription ? `<p>${safeDescription}</p>` : ""
      }<p>${joinUrl ? `Use this link to join the meeting at the scheduled time: <a href="${joinUrl}">${joinUrl}</a>` : escapeHtml(joinLine)}</p><p><a href="${event.link}">Event details</a></p></div>`,
    });
  } catch (error) {
    console.error("[email] Failed to send event registration reminder email", error);
  }
}

/**
 * Host-written "Message attendees" email (event detail page) — the host's own
 * subject/body wrapped in the event's title/date, with reply-to set to the
 * sender so replies reach them directly. Best-effort, same as every other
 * function here.
 */
export async function sendEventAttendeeMessageEmail(
  to: string,
  name: string,
  message: {
    subject: string;
    body: string;
    hostName: string;
    replyTo: string;
    eventTitle: string;
    startsAt: Date;
    timezone: string | null;
    link: string;
    /** Set on the organizer's own confirmation copy: how many attendees the message went to. */
    copyOfRecipientCount?: number;
  },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping event attendee message email to ${to}`);
    return;
  }

  const when = formatEventDateTime(message.startsAt, message.timezone);
  const safeBody = escapeHtml(message.body).replace(/\n/g, "<br>");
  const copyNote =
    message.copyOfRecipientCount !== undefined
      ? `Copy for your records — this message was sent to ${message.copyOfRecipientCount} attendee${message.copyOfRecipientCount === 1 ? "" : "s"}.`
      : null;

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      replyTo: message.replyTo,
      subject: copyNote ? `[Copy] ${message.subject}` : message.subject,
      text: `${copyNote ? `${copyNote}\n\n` : ""}Hi ${name},\n\n${message.hostName} sent a message about "${message.eventTitle}" (${when}):\n\n${message.body}\n\nEvent details: ${message.link}\n\n— The NASIHA Team`,
      html: `<div>${copyNote ? `<p><em>${escapeHtml(copyNote)}</em></p>` : ""}<h1>${escapeHtml(message.eventTitle)}</h1><p>${escapeHtml(when)}</p><p><strong>${escapeHtml(message.hostName)}</strong> sent a message to attendees:</p><p>${safeBody}</p><p><a href="${message.link}">Event details</a></p></div>`,
    });
  } catch (error) {
    console.error("[email] Failed to send event attendee message email", error);
  }
}

/**
 * Notifies the org's contact inbox of a new /contact form submission.
 * Best-effort, same as above: the ContactMessage row is already persisted
 * by the time this runs, so it's the fallback if this send fails or
 * RESEND_API_KEY isn't configured. replyTo is set to the submitter's
 * address so the org can reply directly from their inbox.
 */
const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/**
 * Sent to every member once an admin sends a Board Announcement (§4.10).
 * The one email in this file with an `html` body, not just `text` — the
 * optional cover image can only render as an inline <img>, plain text has
 * no way to show it. `from` is overridden to "NASIHA Board" (rather than
 * this file's default "NASIHA") to match the masked institutional sender
 * identity shown everywhere else the announcement appears (feed, detail
 * page) — see lib/feed-server.ts's ANNOUNCEMENT_SENDER. Best-effort, same
 * as every other function here: the Announcement/Notification rows already
 * exist by the time this runs, so a failed/unconfigured send is non-fatal.
 */
export async function sendAnnouncementEmail(
  to: string,
  announcement: { title: string; body: string; heroImageUrl: string | null; detailUrl: string },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping announcement email to ${to}`);
    return;
  }

  const safeTitle = escapeHtml(announcement.title);
  const safeBody = escapeHtml(announcement.body).replace(/\n/g, "<br>");
  const imageHtml = announcement.heroImageUrl
    ? `<img src="${announcement.heroImageUrl}" alt="" style="max-width:100%;border-radius:8px;margin-bottom:16px" />`
    : "";

  try {
    await sendEmail({
      from: "NASIHA Board <no-reply@mail.nasihaforyou.org>",
      to,
      subject: announcement.title,
      text: `${announcement.title}\n\n${announcement.body}\n\nView online: ${announcement.detailUrl}`,
      html: `<div>${imageHtml}<h1>${safeTitle}</h1><p>${safeBody}</p><p><a href="${announcement.detailUrl}">View online</a></p></div>`,
    });
  } catch (error) {
    console.error("[email] Failed to send announcement email", error);
  }
}

export type WeeklyDigestTeaserEmail = {
  subject: string;
  /** Intro paragraphs, already personalised. */
  introParagraphs: string[];
  highlightLines: string[];
  /** A short "worth a look" line built from a few public titles; null when there are none. */
  titlesLine: string | null;
  visitUrl: string;
  digestUrl: string;
  unsubscribeUrl: string;
};

/**
 * The inactive-member "here's what you've missed" teaser for a published
 * weekly digest. Unlike the other senders in this file it reports whether the
 * send actually went out (true/false) rather than only logging, because the
 * caller counts consecutive digests emailed per member and must not count a
 * failed or skipped one. Never throws. Carries a List-Unsubscribe header as
 * well as the visible link, since this goes to members who didn't ask for it.
 */
export async function sendWeeklyDigestTeaserEmail(to: string, email: WeeklyDigestTeaserEmail): Promise<boolean> {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping weekly digest teaser to ${to}`);
    return false;
  }

  const intro = email.introParagraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("");
  const highlights = email.highlightLines.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  const titles = email.titlesLine ? `<p>${escapeHtml(email.titlesLine)}</p>` : "";
  const html = `<div style="font-family:sans-serif;max-width:560px">${intro}<ul>${highlights}</ul>${titles}<p><a href="${email.visitUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none">Visit NASIHA</a></p><p>Or read the full weekly update: <a href="${email.digestUrl}">${email.digestUrl}</a></p><p style="color:#6b7280;font-size:12px">You're receiving this because it's been a while since you visited. <a href="${email.unsubscribeUrl}">Unsubscribe from these updates</a>.</p></div>`;
  const text = [
    ...email.introParagraphs,
    email.highlightLines.map((line) => `- ${line}`).join("\n"),
    ...(email.titlesLine ? [email.titlesLine] : []),
    `Visit NASIHA: ${email.visitUrl}`,
    `Read the full weekly update: ${email.digestUrl}`,
    `You're receiving this because it's been a while since you visited. Unsubscribe from these updates: ${email.unsubscribeUrl}`,
  ].join("\n\n");

  try {
    const { data, error } = await sendEmail({
      from: "NASIHA <no-reply@mail.nasihaforyou.org>",
      to,
      subject: email.subject,
      text,
      html,
      headers: { "List-Unsubscribe": `<${email.unsubscribeUrl}>` },
    });
    if (error) {
      console.error("[email] Failed to send weekly digest teaser", error);
      return false;
    }
    // sendEmail() reports a withheld test-environment send as a success with
    // this id; that isn't a real delivery, so it mustn't count toward a member's cap.
    return data?.id !== "skipped-non-admin-test-recipient";
  } catch (error) {
    console.error("[email] Failed to send weekly digest teaser", error);
    return false;
  }
}

/**
 * Sent to each SurveyInvitation recipient once a survey is scheduled/opened.
 * respondUrl already carries the recipient's unique token (the magic link
 * that authenticates their response — no login, member or not). `from` is
 * overridden to "NASIHA Board" (rather than this file's default "NASIHA")
 * to match the masked institutional sender identity shown everywhere else
 * an admin-authored survey appears — the feed row, same rationale as
 * sendAnnouncementEmail's identical override (see lib/feed-server.ts's
 * BOARD_SENDER). Best-effort, same rationale as every other function here:
 * the Survey + SurveyInvitation rows already exist by the time this runs,
 * so a failed/unconfigured send is non-fatal.
 */
export async function sendSurveyInviteEmail(
  to: string,
  survey: { title: string; description: string | null; heroImageUrl: string | null; respondUrl: string },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping survey invite email to ${to}`);
    return;
  }

  const safeTitle = escapeHtml(survey.title);
  const safeDescription = survey.description ? escapeHtml(survey.description).replace(/\n/g, "<br>") : "";
  const imageHtml = survey.heroImageUrl
    ? `<img src="${survey.heroImageUrl}" alt="" style="max-width:100%;border-radius:8px;margin-bottom:16px" />`
    : "";

  try {
    await sendEmail({
      from: "NASIHA Board <no-reply@mail.nasihaforyou.org>",
      to,
      subject: `Survey: ${survey.title}`,
      text: `${survey.title}\n${survey.description ? `\n${survey.description}\n` : ""}\nShare your feedback here:\n${survey.respondUrl}\n\n— The NASIHA Team`,
      html: `<div>${imageHtml}<h1>${safeTitle}</h1>${safeDescription ? `<p>${safeDescription}</p>` : ""}<p><a href="${survey.respondUrl}">Take the survey</a></p></div>`,
    });
  } catch (error) {
    console.error("[email] Failed to send survey invite email", error);
  }
}

/**
 * Sent to the recipient whenever a new inbox_message Notification is created
 * (§4.7) — a fresh top-level message or a reply on an existing thread.
 * Best-effort, same as every other function here: the InboxMessage +
 * Notification rows already exist by the time this runs.
 */
export async function sendInboxMessageEmail(
  to: string,
  name: string,
  message: { senderName: string; subject: string | null; snippet: string; threadUrl: string },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping inbox message email to ${to}`);
    return;
  }

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: message.subject ? `New message: ${message.subject}` : `New message from ${message.senderName}`,
      text: `Hi ${name},\n\n${message.senderName} sent you a message${
        message.subject ? ` — "${message.subject}"` : ""
      }:\n\n"${message.snippet}"\n\nReply here:\n${message.threadUrl}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send inbox message email", error);
  }
}

/**
 * Inbox group messages (§4.7) — "started a group with you", "added you", or
 * a new message (throttled by the caller, lib/inbox-groups-server.ts).
 * Best-effort like every other function here.
 */
export async function sendGroupMessageEmail(
  to: string,
  name: string,
  message: {
    kind: "started" | "added" | "message";
    senderName: string;
    subject: string;
    snippet: string | null;
    threadUrl: string;
  },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping group message email to ${to}`);
    return;
  }

  const subjectLine =
    message.kind === "started"
      ? `${message.senderName} started a group message: ${message.subject}`
      : message.kind === "added"
        ? `${message.senderName} added you to a group message: ${message.subject}`
        : `New message in "${message.subject}"`;
  const lead =
    message.kind === "started"
      ? `${message.senderName} started a group message with you — "${message.subject}"`
      : message.kind === "added"
        ? `${message.senderName} added you to a group message — "${message.subject}"`
        : `${message.senderName} posted in your group message "${message.subject}"`;
  const footer =
    message.kind === "message"
      ? "We won't email you about this group again until you've read it."
      : "New messages in this group email you at most once until you've read it.";

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: subjectLine,
      text: `Hi ${name},\n\n${lead}${message.snippet ? `:\n\n"${message.snippet}"` : "."}\n\nRead and reply here:\n${message.threadUrl}\n\n${footer}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send group message email", error);
  }
}

/**
 * Gentle once-per-thread nudge (lib/inbox-reminders.ts) to a recipient who
 * hasn't replied to an inbox message after a few days. Best-effort like every
 * other function here — the sweep has already marked the message processed.
 */
export async function sendInboxReminderEmail(
  to: string,
  name: string,
  message: { senderName: string; subject: string | null; threadUrl: string },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping inbox reminder email to ${to}`);
    return;
  }

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `${message.senderName} is waiting to hear from you`,
      text: `Hi ${name},\n\n${message.senderName} sent you a message${
        message.subject ? ` ("${message.subject}")` : ""
      } a few days ago and hasn't heard back yet. No pressure — a short reply, even just to say you're busy, goes a long way in a community like ours.\n\nRead and reply here:\n${message.threadUrl}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send inbox reminder email", error);
  }
}

/**
 * Sent to whichever party a meeting_request_received/accepted/declined/
 * rescheduled Notification targets (§4.7) — one shared shape since all four
 * events are a single line of context plus a link back to the thread, only
 * the subject/copy differs per call site. Best-effort, same as every other
 * function here: the MeetingRequest + Notification rows already exist by
 * the time this runs.
 */
export async function sendMeetingRequestEmail(
  to: string,
  name: string,
  request: { subject: string; message: string; link: string; ics?: IcsAttachment },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping meeting request email to ${to}`);
    return;
  }

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: request.subject,
      text: `Hi ${name},\n\n${request.message}\n\nView it here:\n${request.link}\n\n— The NASIHA Team`,
      ...(request.ics ? { attachments: [toEmailAttachment(request.ics)] } : {}),
    });
  } catch (error) {
    console.error("[email] Failed to send meeting request email", error);
  }
}

/**
 * Sent to each invitee when an organizer restricts a new Event to a specific
 * list of members (Audience-Restricted Group Events initiative, Objective
 * 01) — always paired with an in-app event_invited Notification, same
 * two-channel pattern as sendMeetingRequestEmail. Copy deliberately names
 * the host and event and asks the recipient to RSVP rather than using
 * generic "you were invited" language — confirmed requirement, not a
 * stylistic choice. Best-effort, same rationale as every other function
 * here: the Event/EventInvitee/Notification rows already exist by the time
 * this runs.
 */
export async function sendEventInviteEmail(
  to: string,
  name: string,
  event: {
    hostName: string;
    title: string;
    startsAt: Date;
    timezone: string | null;
    link: string;
    /** Calendar invite for this recipient — set only for events not backed by a Google Calendar event (Google emails its own invite for those). */
    ics?: IcsAttachment;
    /** An invitee added after the event was over — "shared with you" copy instead of an RSVP ask. */
    hasEnded?: boolean;
  },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping event invite email to ${to}`);
    return;
  }

  const when = formatEventDateTime(event.startsAt, event.timezone);

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: event.hasEnded ? `Shared with you: ${event.title}` : `You're invited: ${event.title}`,
      text: event.hasEnded
        ? `Hi ${name},\n\n${event.hostName} shared the past event "${event.title}" (held ${when}) and its discussion with you.\n\nView the event and join the discussion here:\n${event.link}\n\n— The NASIHA Team`
        : `Hi ${name},\n\n${event.hostName} has requested your attendance at "${event.title}" on ${when}. Please RSVP.\n\nView details and RSVP here:\n${event.link}\n\n— The NASIHA Team`,
      ...(event.ics ? { attachments: [toEmailAttachment(event.ics)] } : {}),
    });
  } catch (error) {
    console.error("[email] Failed to send event invite email", error);
  }
}

/**
 * Sent to every member when a host schedules a new community-visibility
 * (public) event — the all-members broadcast counterpart to
 * sendEventInviteEmail's targeted "you were invited" copy, always paired
 * with an in-app event_published Notification. Best-effort, same rationale
 * as every other function here: the Event/Notification rows already exist
 * by the time this runs. `isReminder` swaps the "scheduled a new event"
 * copy for reminder copy — set only by a manual "Resend Notifications"
 * click (lib/events-server.ts's resendEventNotifications), never by the
 * automatic send at creation time.
 */
export async function sendEventAnnouncementEmail(
  to: string,
  name: string,
  event: {
    hostName: string;
    title: string;
    description: string | null;
    startsAt: Date;
    timezone: string | null;
    link: string;
    isReminder?: boolean;
  },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping event announcement email to ${to}`);
    return;
  }

  const when = formatEventDateTime(event.startsAt, event.timezone);
  const description = event.description?.trim() || null;
  const safeDescription = description ? escapeHtml(description).replace(/\n/g, "<br>") : "";
  const introText = event.isReminder
    ? `${event.hostName} wanted to remind you about an upcoming event: "${event.title}" on ${when}.`
    : `${event.hostName} scheduled a new event: "${event.title}" on ${when}.`;

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `${event.isReminder ? "Reminder" : "New event"}: ${event.title}`,
      text: `Hi ${name},\n\n${introText}${
        description ? `\n\n${description}` : ""
      }\n\nView details here:\n${event.link}\n\n— The NASIHA Team`,
      html: `<div><h1>${escapeHtml(event.title)}</h1><p>${escapeHtml(introText)}</p>${
        safeDescription ? `<p>${safeDescription}</p>` : ""
      }<p><a href="${event.link}">View details</a></p></div>`,
    });
  } catch (error) {
    console.error("[email] Failed to send event announcement email", error);
  }
}

/**
 * Sent to a member right after they RSVP `going` to an event (§4.6) —
 * the calendar-invite counterpart to sendEventRegistrationConfirmationEmail's
 * anonymous-visitor flow. Carries a `.ics` attachment (built by the caller
 * via buildEventIcs, same hand-rolled generator the /api/events/:id/ics
 * download route uses) so the event lands on the member's own calendar
 * app, not just NASIHA's. Only fired on `going`, never on cancelling back
 * out of an RSVP — see rsvpToEvent. Best-effort, same rationale as every
 * other function here: the RSVP row already exists by the time this runs.
 */
export async function sendRsvpConfirmationEmail(
  to: string,
  name: string,
  event: {
    id: string;
    title: string;
    startsAt: Date;
    timezone: string | null;
    meetingUrl: string | null;
    livekitRoomName: string | null;
    link: string;
    icsContent: string;
    icsFilename: string;
  },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping RSVP confirmation email to ${to}`);
    return;
  }

  const when = formatEventDateTime(event.startsAt, event.timezone);
  // Links to the in-app waiting-room page, same platform-agnostic
  // convention as sendEventRegistrationConfirmationEmail — resolves a
  // pasted link vs Nasiha Conference (LiveKit) itself, and previously
  // linking straight to event.meetingUrl silently dropped the join line
  // entirely for LiveKit events (meetingUrl is only set for pasted links).
  const joinLine = (event.meetingUrl || event.livekitRoomName)
    ? `Join the event: ${APP_URL}/meet/event/${event.id}`
    : "We'll share the joining details closer to the event.";

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `You're going: ${event.title}`,
      text: `Hi ${name},\n\nYou're confirmed for "${event.title}" on ${when}. We've attached a calendar invite so it's on your calendar.\n\n${joinLine}\n\nView details here:\n${event.link}\n\n— The NASIHA Team`,
      attachments: [
        {
          filename: event.icsFilename,
          content: Buffer.from(event.icsContent, "utf-8"),
          contentType: "text/calendar",
        },
      ],
    });
  } catch (error) {
    console.error("[email] Failed to send RSVP confirmation email", error);
  }
}

/**
 * Sent for a restricted event's post-creation lifecycle changes — removed
 * from the invited list, cancelled, or rescheduled (Audience-Restricted
 * Group Events, Objective 03) — one shared shape since all three are a
 * single line of context plus a link back to the event, only the
 * subject/copy differs per call site, same "one function per lifecycle
 * family" precedent as sendMeetingRequestEmail. Best-effort, same
 * rationale as every other function here: the Event/Notification rows
 * already exist by the time this runs.
 */
export async function sendEventLifecycleEmail(
  to: string,
  name: string,
  event: { subject: string; message: string; link?: string; ics?: IcsAttachment },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping event lifecycle email to ${to}`);
    return;
  }

  try {
    const viewLine = event.link ? `\n\nView it here:\n${event.link}` : "";
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: event.subject,
      text: `Hi ${name},\n\n${event.message}${viewLine}\n\n— The NASIHA Team`,
      ...(event.ics ? { attachments: [toEmailAttachment(event.ics)] } : {}),
    });
  } catch (error) {
    console.error("[email] Failed to send event lifecycle email", error);
  }
}

/**
 * Sent to each invitee when a restricted Knowledge Library item becomes
 * visible to them — either because a Steward publishes an item they were
 * already invited to, or because they're added to an already-published
 * restricted item's invited list (Restricted Knowledge Library
 * Submissions, Objective 05) — mirrors sendEventInviteEmail's two-channel
 * pattern (always paired with an in-app library_item_shared Notification).
 * Best-effort, same rationale as every other function here: the
 * KnowledgeItem/KnowledgeItemInvitee/Notification rows already exist by
 * the time this runs.
 */
export async function sendLibraryInviteEmail(
  to: string,
  name: string,
  item: { contributorName: string; title: string; link: string },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping library invite email to ${to}`);
    return;
  }

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `You now have access: ${item.title}`,
      text: `Hi ${name},\n\n${item.contributorName} has shared "${item.title}" in the Knowledge Library with you.\n\nView it here:\n${item.link}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send library invite email", error);
  }
}

/**
 * Sent when a member is removed from a restricted Knowledge Library item's
 * invited list (Restricted Knowledge Library Submissions, Objective 05) —
 * mirrors sendEventLifecycleEmail's shared lifecycle shape. Best-effort,
 * same rationale as every other function here: the
 * KnowledgeItem/Notification rows already exist by the time this runs.
 */
export async function sendLibraryLifecycleEmail(
  to: string,
  name: string,
  item: { subject: string; message: string; link?: string },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping library lifecycle email to ${to}`);
    return;
  }

  try {
    const viewLine = item.link ? `\n\nView it here:\n${item.link}` : "";
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: item.subject,
      text: `Hi ${name},\n\n${item.message}${viewLine}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send library lifecycle email", error);
  }
}

/**
 * Sent when a member is invited to review a Peer Review & Feedback item —
 * mirrors sendLibraryInviteEmail exactly (same "you now have access" shape),
 * fired alongside the paired in-app peer_review_invited notification.
 */
export async function sendReviewInviteEmail(
  to: string,
  name: string,
  item: { submitterName: string; title: string; link: string },
) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping review invite email to ${to}`);
    return;
  }

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `You've been invited to review: ${item.title}`,
      text: `Hi ${name},\n\n${item.submitterName} has invited you to review "${item.title}" in Peer Review & Feedback.\n\nView it here:\n${item.link}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send review invite email", error);
  }
}

/**
 * Sent when a member is removed from a ReviewItem's invited list, or when a
 * volunteer offer is declined — mirrors sendLibraryLifecycleEmail's shared
 * lifecycle shape.
 */
export async function sendReviewLifecycleEmail(to: string, name: string, item: { subject: string; message: string; link?: string }) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping review lifecycle email to ${to}`);
    return;
  }

  try {
    const viewLine = item.link ? `\n\nView it here:\n${item.link}` : "";
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: item.subject,
      text: `Hi ${name},\n\n${item.message}${viewLine}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send review lifecycle email", error);
  }
}

/**
 * Sent to a Friend-tier member when an admin decides their in-app tier-upgrade
 * request (lib/tier-upgrade-server.ts), paired with a tier_upgrade_decision
 * bell notification. A rejection's admin note is passed in only when the
 * admin marked it visible to the applicant.
 */
export async function sendTierUpgradeDecisionEmail(
  to: string,
  name: string,
  decision: { approved: boolean; tierLabel: string; note?: string | null },
): Promise<void> {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping tier upgrade decision email to ${to}`);
    return;
  }

  const body = decision.approved
    ? `Good news: the Board approved your request, and you're now a(n) ${decision.tierLabel} of NASIHA. You can now message members and request 1:1 meetings from the Member Directory and your Inbox:\n\n${APP_URL}/inbox`
    : `Thank you for asking to become a(n) ${decision.tierLabel}. The Board has decided not to approve the request at this time, and you remain a Friend of NASIHA.${decision.note ? `\n\nNote from the Board:\n${decision.note}` : ""}`;

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: decision.approved ? "Your NASIHA membership upgrade was approved" : "About your NASIHA membership upgrade request",
      text: `Hi ${name},\n\n${body}\n\n— The NASIHA Team`,
    });
  } catch (error) {
    console.error("[email] Failed to send tier upgrade decision email", error);
  }
}

export async function sendContactMessageEmail(message: {
  name: string;
  email: string;
  services: ContactService[];
  subject: string;
  message: string;
}, member?: { id: string; email: string }) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping contact notification from ${message.email}`);
    return;
  }

  const servicesLine = message.services.length
    ? `Services: ${message.services.map((service) => CONTACT_SERVICE_LABELS[service]).join(", ")}\n`
    : "";

  const isAccountSupport = message.services.includes(ContactService.account_support);
  const memberLine = member ? `Signed-in member: ${member.email} (id ${member.id})\n` : "";

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to: CONTACT_EMAIL,
      replyTo: message.email,
      subject: `${isAccountSupport ? "[Account support]" : "[Contact form]"} ${message.subject}`,
      text: `From: ${message.name} <${message.email}>\n${memberLine}${servicesLine}\n${message.message}`,
    });
  } catch (error) {
    console.error("[email] Failed to send contact notification email", error);
  }
}

/**
 * An admin's one-way reply to a /contact submission (§4.15's admin audit
 * trail work — see lib/contact-server.ts's replyToContactMessage). Unlike
 * every other function in this file, this is NOT best-effort: sending IS
 * the action the admin took, so a failed/unconfigured send must throw and
 * surface as an error rather than being silently swallowed, which would
 * otherwise leave the message marked read and logged as replied with no
 * email ever having gone out. No inbound reply-to-this-address path exists
 * (the apex domain has no receiving/forwarding set up), hence the footer
 * pointing back to /contact for any follow-up.
 */
export async function sendContactMessageReplyEmail(to: string, originalSubject: string, body: string): Promise<void> {
  if (!resend) {
    throw new Error("RESEND_API_KEY not set — cannot send a reply email.");
  }

  const contactUrl = `${APP_URL}/contact`;
  const footer = `\n\n---\nThis is a one-way message — please do not reply to this email. If you have another question, use our Contact Us page:\n${contactUrl}`;

  await sendEmail({
    from: FROM_EMAIL,
    to,
    subject: `Re: ${originalSubject}`,
    text: `${body}${footer}`,
  });
}

/**
 * Fires whenever creating a Nasiha Conference (LiveKit) room fails (see
 * lib/livekit.ts's notifyAdminsOfLiveKitFailure) — surfaces it within
 * minutes instead of only when a member notices a missing meeting link. One
 * email to every admin rather than a per-admin loop — the recipient list is
 * small and internal, so seeing each other in `to` is expected. Best-effort
 * like every other function here: the caller already treats the underlying
 * failure as best-effort, so this alert must not throw on top of it.
 */
export async function sendMeetingIntegrationAlertEmail(
  admins: { email: string; name: string | null }[],
  details: { topic: string; errorMessage: string },
) {
  if (!resend || admins.length === 0) return;

  try {
    await sendEmail({
      from: FROM_EMAIL,
      to: admins.map((admin) => admin.email),
      subject: "[NASIHA] URGENT — Admin action required: meeting room creation failed",
      text: `Creating the Nasiha Conference meeting room failed for "${details.topic}".\n\nError: ${details.errorMessage}\n\nCheck that the LiveKit server is up and LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET are correct. The event/meeting itself was still created successfully, just without a meeting room.`,
    });
  } catch (error) {
    console.error("[email] Failed to send meeting integration alert email", error);
  }
}

/**
 * "Say hello" from People you met here (lib/guest-hello-server.ts): a member
 * writing to a guest they met in a session. Sent from NASIHA with the member
 * as `replyTo` (and BCC'd a copy), so the guest's reply goes straight to the
 * member — the compose dialog tells the member their address will be
 * visible to the guest this way. The guest's address is never shown to the
 * member. `message` is the member's free text and is escaped.
 */
export async function sendGuestHelloEmail(params: {
  to: string;
  guestName: string | null;
  senderName: string;
  senderEmail: string;
  eventTitle: string;
  message: string;
  /** The guest's /join?gi= link — null when they're already a member or applicant. */
  joinInviteUrl: string | null;
}): Promise<SendResult> {
  const { to, guestName, senderName, senderEmail, eventTitle, message, joinInviteUrl } = params;
  if (!resend) {
    const error = "RESEND_API_KEY not set";
    console.warn(`[email] ${error} — skipping guest hello email to ${to}`);
    return { ok: false, error };
  }

  const greeting = guestName ? `Hi ${guestName},` : "Hi,";
  const joinText = joinInviteUrl
    ? `\n\nNASIHA is a member-driven community for sharing knowledge and peer feedback. If you'd like to join, you can apply here:\n${joinInviteUrl}`
    : "";
  const joinHtml = joinInviteUrl
    ? `<p>NASIHA is a member-driven community for sharing knowledge and peer feedback. If you'd like to join, <a href="${joinInviteUrl}">apply here</a>.</p>`
    : "";
  const safeSender = escapeHtml(senderName);

  try {
    const { error } = await sendEmail({
      from: FROM_EMAIL,
      to,
      bcc: senderEmail,
      replyTo: senderEmail,
      subject: `${senderName} said hello after "${eventTitle}"`,
      text: `${greeting}\n\n${senderName} met you at "${eventTitle}", a NASIHA community event, and wrote:\n\n"${message}"\n\nJust reply to this email to answer ${senderName} directly.${joinText}\n\n— The NASIHA Team`,
      html: `<div>
        <p>${escapeHtml(greeting)}</p>
        <p>${safeSender} met you at <strong>${escapeHtml(eventTitle)}</strong>, a NASIHA community event, and wrote:</p>
        <blockquote style="margin:16px 0;padding:8px 16px;border-left:3px solid #d4d4d8;color:#3f3f46;white-space:pre-wrap">${escapeHtml(message)}</blockquote>
        <p>Just reply to this email to answer ${safeSender} directly.</p>
        ${joinHtml}
        <p>— The NASIHA Team</p>
      </div>`,
    });
    if (error) {
      console.error("[email] Failed to send guest hello email", error);
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (error) {
    console.error("[email] Failed to send guest hello email", error);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The 6-digit code a member types into /settings → Change Email to prove
 * they can receive mail at the new address. Unlike most sends here this one
 * is NOT best-effort: without it the change can't proceed, so the caller
 * surfaces a failure to the member instead of pretending it went out.
 */
export async function sendEmailChangeCodeEmail(to: string, code: string): Promise<SendResult> {
  if (!resend) {
    const error = "RESEND_API_KEY not set";
    console.warn(`[email] ${error} — skipping email-change code to ${to}`);
    return { ok: false, error };
  }
  try {
    const { error } = await sendEmail({
      from: FROM_EMAIL,
      to,
      subject: `Your NASIHA verification code: ${code}`,
      text: `Someone (hopefully you) asked to change the sign-in email of a NASIHA account to this address.\n\nYour verification code is: ${code}\n\nIt expires in 15 minutes. If you didn't ask for this, you can ignore this email — nothing changes unless the code is entered.\n\n— The NASIHA Team`,
      html: `<div>
        <p>Someone (hopefully you) asked to change the sign-in email of a NASIHA account to this address.</p>
        <p>Your verification code is:</p>
        <p style="font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace">${code}</p>
        <p>It expires in 15 minutes. If you didn't ask for this, you can ignore this email — nothing changes unless the code is entered.</p>
        <p>— The NASIHA Team</p>
      </div>`,
    });
    if (error) {
      console.error("[email] Failed to send email-change code", error);
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (error) {
    console.error("[email] Failed to send email-change code", error);
    return { ok: false, error: error instanceof Error ? error.message : "Unknown error" };
  }
}

/**
 * Security notice to the OLD address once a sign-in email change has gone
 * through (by the member or by an admin), so an unexpected change doesn't
 * go unnoticed. Best-effort: the change has already happened.
 */
export async function sendEmailChangedNoticeEmail(
  oldEmail: string,
  newEmail: string,
  changedByAdmin: boolean,
): Promise<void> {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping email-changed notice to ${oldEmail}`);
    return;
  }
  const who = changedByAdmin ? "A NASIHA admin changed" : "You changed";
  const safeNewEmail = escapeHtml(newEmail);
  try {
    const { error } = await sendEmail({
      from: FROM_EMAIL,
      to: oldEmail,
      replyTo: CONTACT_EMAIL,
      subject: "Your NASIHA sign-in email was changed",
      text: `${who} the sign-in email of your NASIHA account from this address to ${newEmail}.\n\nFrom now on, sign in with ${newEmail}; NASIHA emails will go there too.\n\nIf you didn't expect this, reply to this email or contact ${CONTACT_EMAIL} right away.\n\n— The NASIHA Team`,
      html: `<div>
        <p>${who} the sign-in email of your NASIHA account from this address to <strong>${safeNewEmail}</strong>.</p>
        <p>From now on, sign in with ${safeNewEmail}; NASIHA emails will go there too.</p>
        <p>If you didn't expect this, reply to this email or contact <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a> right away.</p>
        <p>— The NASIHA Team</p>
      </div>`,
    });
    if (error) console.error("[email] Failed to send email-changed notice", error);
  } catch (error) {
    console.error("[email] Failed to send email-changed notice", error);
  }
}

/**
 * Sent to the NEW address when an admin changes a member's sign-in email
 * (the member flow skips it — they just proved they read that inbox). The
 * old-address notice can't be relied on here: losing access to the old
 * inbox is the usual reason an admin makes the change. Best-effort.
 */
export async function sendEmailChangedConfirmationEmail(newEmail: string): Promise<void> {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping email-changed confirmation to ${newEmail}`);
    return;
  }
  const safeNewEmail = escapeHtml(newEmail);
  const signInUrl = `${APP_URL}/sign-in`;
  try {
    const { error } = await sendEmail({
      from: FROM_EMAIL,
      to: newEmail,
      replyTo: CONTACT_EMAIL,
      subject: "Your NASIHA sign-in email is now this address",
      text: `A NASIHA admin changed the sign-in email of your NASIHA account to ${newEmail}.\n\nFrom now on, sign in with this address — your password stays the same. If you don't remember it, use "Forgot password" on the sign-in page:\n\n${signInUrl}\n\nNASIHA emails will come here from now on. If you didn't expect this, reply to this email or contact ${CONTACT_EMAIL}.\n\n— The NASIHA Team`,
      html: `<div>
        <p>A NASIHA admin changed the sign-in email of your NASIHA account to <strong>${safeNewEmail}</strong>.</p>
        <p>From now on, sign in with this address — your password stays the same. If you don't remember it, use "Forgot password" on the sign-in page.</p>
        <p>
          <a href="${signInUrl}" style="display:inline-block;padding:12px 24px;background-color:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">Sign in to NASIHA</a>
        </p>
        <p>NASIHA emails will come here from now on. If you didn't expect this, reply to this email or contact <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.</p>
        <p>— The NASIHA Team</p>
      </div>`,
    });
    if (error) console.error("[email] Failed to send email-changed confirmation", error);
  } catch (error) {
    console.error("[email] Failed to send email-changed confirmation", error);
  }
}
