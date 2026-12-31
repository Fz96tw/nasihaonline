// Guard tests for project-wide Planwright invariants that can be checked from
// the source (plus a few pure helpers called directly). The DB-backed guards
// live in lib/project-rules.db.test.ts and lib/ledger-rules.db.test.ts.
//
// Each check names the files it reads. Where a rule has reviewed exceptions,
// they're listed with a reason, so new code that doesn't fit fails here until
// someone looks at it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { documentHeaders } from "./document-headers.ts";
import { sanitizeKnowledgeItemBody } from "./library-body-sanitize.ts";
import { PASTED_IMAGE_PROXY_PREFIXES } from "./pasted-images.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" || name === "generated" || name === "test-support" || name.startsWith(".") ? [] : walk(path);
    }
    return /\.(ts|tsx|mjs)$/.test(name) && !/\.test\.ts$/.test(name) ? [relative(WEB, path)] : [];
  });
}

/** Every non-test source file in the app, as paths relative to web/. */
const SOURCES = ["app", "components", "lib", "scripts"].flatMap((dir) => walk(join(WEB, dir))).concat("middleware.ts");
const cache = new Map<string, string>();
const read = (path: string) => {
  if (!cache.has(path)) cache.set(path, readFileSync(join(WEB, path), "utf8"));
  return cache.get(path)!;
};
/** A file's source without comments, so a function named in a comment doesn't count as a use. */
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const filesMatching = (pattern: RegExp) => SOURCES.filter((path) => pattern.test(code(path)));

/** The parenthesized arguments of every call matching `callee` (which must end just before the "("). */
function callArgs(text: string, callee: RegExp): string[] {
  const results: string[] = [];
  const pattern = new RegExp(callee.source + "\\(", "g");
  for (const match of Array.from(text.matchAll(pattern))) {
    let depth = 0;
    const start = match.index! + match[0].length - 1;
    for (let i = start; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) {
        results.push(text.slice(start + 1, i));
        break;
      }
    }
  }
  return results;
}

/** A top-level function's source, from its declaration to the closing brace at column 0. */
function functionSource(text: string, name: string): string {
  const start = text.search(new RegExp(`(?:^|\\n)(?:export )?(?:default )?(?:async )?function ${name}\\b`));
  assert.ok(start >= 0, `function ${name} not found`);
  const end = text.indexOf("\n}\n", start + 1);
  return text.slice(start, end + 2).trimStart();
}

/** Files (relative to web/) that import from the given module, e.g. "@/lib/conduct-server". */
const importersOf = (module: string, name?: string) =>
  SOURCES.filter((path) => {
    const text = read(path);
    const imports = Array.from(text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/g));
    return imports.some(([, names, from]) => from === module && (!name || new RegExp(`\\b${name}\\b`).test(names)));
  });

const ADMIN_ONLY = /^app\/(admin|api\/admin)\//;

// --- csrf-on-mutations ------------------------------------------------------

describe("CSRF on mutations", () => {
  const middleware = read("middleware.ts");

  test("[INV:csrf-on-mutations] middleware refuses any non-GET/HEAD/OPTIONS /api request whose CSRF header doesn't match its cookie", () => {
    assert.match(middleware, /const SAFE_METHODS = new Set\(\["GET", "HEAD", "OPTIONS"\]\);/);
    assert.match(middleware, /function isApiRoute\(pathname: string\) \{\s*return pathname\.startsWith\("\/api"\);/);
    const check = middleware.match(/if \(isApiRoute\(pathname\) && !isWebhookRoute\(pathname\)\) \{\s*if \(!SAFE_METHODS\.has\(request\.method\)\) \{([\s\S]*?)\n {4}\}\n {2}\}/);
    assert.ok(check, "the CSRF check is missing or no longer covers every /api route except webhooks");
    assert.match(check[1], /request\.cookies\.get\(CSRF_COOKIE\)/);
    assert.match(check[1], /request\.headers\.get\(CSRF_HEADER\)/);
    assert.match(check[1], /!cookieToken \|\| !headerToken \|\| cookieToken !== headerToken/);
    assert.match(check[1], /status: 403/);
    assert.match(middleware, /"\/\(api\|trpc\)\(\.\*\)"/, "the middleware matcher must cover every /api path");
  });

  test("[INV:csrf-on-mutations] only /api/webhooks/* is exempt, and the requests that skip the check entirely can't change anything", () => {
    assert.match(middleware, /function isWebhookRoute\(pathname: string\) \{\s*return pathname\.startsWith\("\/api\/webhooks"\);/);
    const exempt = Array.from(middleware.matchAll(/isWebhookRoute\(/g)).length;
    assert.equal(exempt, 3, "isWebhookRoute should be defined once and used only by the CSRF check and the cookie issuer");

    // middleware() hands everything to Clerk (and the CSRF check) except these.
    const entry = functionSource(middleware, "middleware");
    const bypasses = Array.from(entry.matchAll(/if \((.+?)\) return NextResponse\.next\(\);/g)).map((match) => match[1]);
    assert.deepEqual(bypasses, ['request.nextUrl.pathname === "/api/health"', "isMcpRoute(request.nextUrl.pathname)"]);
    // /api/health only answers GET; the MCP routes live outside /api (Bearer-token auth, no cookies).
    const health = read("app/api/health/route.ts");
    assert.deepEqual(Array.from(health.matchAll(/export (?:async )?function (\w+)/g)).map((m) => m[1]), ["GET"]);
    assert.doesNotMatch(functionSource(middleware, "isMcpRoute"), /"\/api/);
  });
});

// --- same-site-redirects ----------------------------------------------------

describe("Same-site redirects", () => {
  /** Redirects whose target isn't a fixed path, and why each target is safe. */
  const DYNAMIC_REDIRECTS: Record<string, { target: string; reason: string }> = {
    "app/(default)/sign-in/[[...sign-in]]/page.tsx": { target: 'safeRedirectPath(redirectUrl) ?? "/whats-new"', reason: "redirect_url, checked same-site" },
    "app/(default)/surveys/[id]/page.tsx": { target: "query ? `${target}?${query}` : target", reason: "fixed path; only the query string varies" },
    "app/(member)/forums/[category]/[threadId]/page.tsx": { target: "groupRedirect.participantLink", reason: "server-built Inbox path" },
    "app/(member)/meet/[kind]/[id]/page.tsx": { target: "status.meetingUrl", reason: "the event's stored meeting link, for someone allowed to join" },
    "app/from-the-web/[id]/open/route.ts": { target: "target", reason: "a published article's stored publisher link" },
    "app/api/events/[id]/recording/[recordingId]/route.ts": { target: "url", reason: "short-lived signed recording link" },
    "app/api/events/[id]/recording/download/route.ts": { target: "url", reason: "short-lived signed recording link" },
    "app/api/inbox/meeting-requests/[id]/recording/[recordingId]/route.ts": { target: "url", reason: "short-lived signed recording link" },
    "app/api/inbox/meeting-requests/[id]/recording/download/route.ts": { target: "url", reason: "short-lived signed recording link" },
    "middleware.ts": { target: 'new URL("/whats-new", request.url)', reason: "fixed path" },
    "app/(wrap)/wrap/[id]/page.tsx": { target: "signInHref(returnTo)", reason: "sign-in with this wrap's own path as redirect_url (encoded)" },
    "app/(wrap)/wrap/[id]/image/route.tsx": { target: "new URL(signInHref(returnTo), request.url)", reason: "sign-in with this wrap's own path as redirect_url (encoded)" },
  };

  test("[INV:same-site-redirects] every redirect to a target that isn't a fixed path is reviewed; a redirect_url is only followed through safeRedirectPath", () => {
    const found: Record<string, string[]> = {};
    for (const path of SOURCES.filter((p) => p.startsWith("app/") || p === "middleware.ts")) {
      const text = code(path);
      const targets = [...callArgs(text, /(?<![\w.])redirect/), ...callArgs(text, /(?:NextResponse|Response)\.redirect/)]
        .map((args) => args.split(/,\s*\{/)[0].trim())
        .filter((target) => !/^"\/[^"]*"$/.test(target) && !/^`\/[^`$]*(\$\{[\w.]+\}[^`$]*)*`$/.test(target));
      if (targets.length > 0) found[path] = targets;
    }
    for (const [path, targets] of Object.entries(found)) {
      const reviewed = DYNAMIC_REDIRECTS[path];
      assert.ok(reviewed, `${path} redirects to ${targets.join(", ")}; review it and list it in DYNAMIC_REDIRECTS`);
      assert.deepEqual(targets, [reviewed.target], `${path}'s redirect target changed; review it again`);
    }
    for (const path of Object.keys(DYNAMIC_REDIRECTS)) assert.ok(found[path], `${path} is listed but no longer redirects dynamically`);

    for (const path of filesMatching(/redirect_url/)) {
      const text = read(path);
      if (!/searchParams/.test(text)) continue; // builds links, doesn't read the parameter
      assert.match(text, /safeRedirectPath\(/, `${path} reads redirect_url without safeRedirectPath`);
    }
  });
});

// --- accounts-only-via-approval ---------------------------------------------

describe("Accounts only via approval", () => {
  test("[INV:accounts-only-via-approval] only lib/clerk-admin.ts creates Clerk accounts or invitations, and only the admin approval flow calls it", () => {
    assert.deepEqual(filesMatching(/\.createInvitation\(|\.users\.createUser\(|createSignInToken\(/), ["lib/clerk-admin.ts"]);
    const callers = filesMatching(/\bprovisionMemberAccount\(|\bresendMemberInvitation\(/).filter((path) => path !== "lib/clerk-admin.ts");
    assert.deepEqual(callers.sort(), [
      "app/api/admin/applications/[id]/resend-invite/route.ts",
      "app/api/admin/applications/[id]/route.ts",
      "scripts/create-test-user.ts",
    ]);
    for (const route of callers.filter((path) => path.startsWith("app/"))) {
      assert.match(read(route), /requireRole\(\[Role\.admin\]\)/, `${route} must require the admin role`);
    }
    const approve = read("app/api/admin/applications/[id]/route.ts");
    const branch = approve.slice(approve.indexOf('if (parsed.data.action === "approve")'));
    assert.ok(branch.indexOf("provisionMemberAccount(") > 0, "accounts are provisioned only in the approve branch");
    assert.ok(approve.indexOf("PENDING_STATUSES.has(application.status)") < approve.indexOf("provisionMemberAccount("), "only a pending application can be approved");
  });

  test("[INV:accounts-only-via-approval] there's no sign-up page; the only <SignUp> mount is the invitation-ticket page", () => {
    assert.deepEqual(filesMatching(/<SignUp\b/), ["app/(default)/accept-invite/[[...accept-invite]]/page.tsx"]);
    assert.equal(SOURCES.some((path) => /sign-?up/i.test(path)), false, "a sign-up route exists");
  });

  test("[INV:accounts-only-via-approval] local User rows come only from Clerk sync, whose role defaults to applicant, and the system account", () => {
    assert.deepEqual(filesMatching(/\b(db|tx)\.user\.(create|createMany|upsert)\(/).sort(), ["lib/clerk-sync.ts", "lib/system-user.ts"]);
    const sync = read("lib/clerk-sync.ts");
    assert.match(functionSource(sync, "roleFromMetadata"), /\? \(role as Role\) : Role\.applicant;/);
    // The role only ever comes from Clerk publicMetadata, which only the server sets (clerk-admin.ts).
    assert.doesNotMatch(sync, /unsafeMetadata/);
    assert.match(read("lib/system-user.ts"), /tier: null,/);
  });
});

// --- applications-never-deleted ---------------------------------------------

describe("Applications never deleted", () => {
  test("[INV:applications-never-deleted] no code deletes a membership application, and nothing cascades into one", () => {
    assert.deepEqual(filesMatching(/membershipApplication\.(delete|deleteMany)\(/), []);
    assert.deepEqual(filesMatching(/DELETE\s+FROM\s+"?membership_applications/i), []);
    const schema = read("prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model MembershipApplication {"), schema.indexOf("\n}\n", schema.indexOf("model MembershipApplication {")));
    assert.doesNotMatch(model, /onDelete: Cascade/, "a relation would delete applications along with its parent");
  });

  test("[INV:applications-never-deleted] a decided application can't be re-decided, and its decision and notes are never cleared", () => {
    const route = read("app/api/admin/applications/[id]/route.ts");
    assert.match(route, /const PENDING_STATUSES = new Set\(\["submitted", "under_review"\]\);/);
    assert.match(route, /if \(!PENDING_STATUSES\.has\(application\.status\)\) \{[\s\S]*?status: 409/);
    const writes = SOURCES.flatMap((path) => callArgs(read(path), /membershipApplication\.(?:update|updateMany|upsert)/).map((args) => ({ path, args })));
    for (const { path, args } of writes) {
      assert.doesNotMatch(args, /\b(adminNote|reviewedAt|reviewedByEmail|assignedTier): null/, `${path} clears a decision field`);
      assert.doesNotMatch(args, /status: "(submitted|under_review)"|ApplicationStatus\.(submitted|under_review)/, `${path} reopens an application`);
    }
  });
});

// --- board-sender-anonymous -------------------------------------------------

describe("Board sender anonymous", () => {
  const feed = read("lib/feed-server.ts");

  test("[INV:board-sender-anonymous] the feed and the announcement page show Board posts as \"NASIHA Board\", never the sending admin", () => {
    assert.match(feed, /const BOARD_SENDER = \{\s*id: null,\s*name: "NASIHA Board",\s*avatarUrl: ORGANIZATION_AVATAR_URL,/);
    for (const kind of ["announcement", "survey"]) {
      const rows = Array.from(feed.matchAll(new RegExp(`type: "${kind}",`, "g")));
      assert.ok(rows.length > 0, `no ${kind} feed rows found`);
      for (const row of rows) {
        const item = feed.slice(row.index!, feed.indexOf("\n    }", row.index!));
        assert.match(item, /author: (BOARD_SENDER|\{ \.\.\.BOARD_SENDER)/, `a ${kind} feed row has a different author`);
      }
    }
    for (const query of [...callArgs(feed, /db\.announcement\.(?:findMany|findUnique|findFirst)/), ...callArgs(feed, /db\.survey\.(?:findMany|findUnique|findFirst)/)]) {
      assert.doesNotMatch(query, /\bauthor\b|authorId/, "the feed loads the sending admin");
    }
  });

  test("[INV:board-sender-anonymous] the unmasked sender lists are only used by admin pages", () => {
    const unmasked: [string, string][] = [
      ["@/lib/announcements-server", "listAnnouncementHistory"],
      ["@/lib/announcements-server", "listAnnouncementDrafts"],
      ["@/lib/announcements-server", "getAnnouncementDraft"],
      ["@/lib/surveys-server", "listSurveyHistory"],
    ];
    for (const [module, name] of unmasked) {
      const importers = importersOf(module, name);
      assert.ok(importers.length > 0, `${name} has no importers; update this list`);
      for (const path of importers) assert.match(path, ADMIN_ONLY, `${path} isn't an admin page but uses ${name}`);
    }
  });

  test("[INV:board-sender-anonymous] Board emails, notifications and search entries name the Board, not the admin", () => {
    const email = read("lib/email.ts");
    for (const sender of ["sendAnnouncementEmail", "sendSurveyInviteEmail"]) {
      assert.match(functionSource(email, sender), /from: "NASIHA Board <no-reply@mail\.nasihaforyou\.org>"/, `${sender} isn't sent as NASIHA Board`);
    }
    const announcements = read("lib/announcements-server.ts");
    for (const message of Array.from(announcements.matchAll(/message: `([^`]*)`/g))) {
      assert.match(message[1], /^NASIHA Board /, `an announcement notification reads "${message[1]}"`);
    }
    const index = read("lib/search-index-sync.ts");
    for (const name of ["syncAnnouncementToIndex", "syncSurveyToIndex"]) {
      assert.doesNotMatch(functionSource(index, name), /\bauthor/, `${name} indexes the sending admin`);
    }
  });
});

// --- conduct-records-private ------------------------------------------------

describe("Conduct records private", () => {
  const conduct = read("lib/conduct-server.ts");

  test("[INV:conduct-records-private] conduct records are read only through lib/conduct-server.ts (plus admin report counts)", () => {
    const readers = filesMatching(/codeOfConductViolation\./).filter((path) => path !== "lib/conduct-server.ts");
    assert.deepEqual(readers, ["lib/reports-server.ts"]);
    const calls = Array.from(read("lib/reports-server.ts").matchAll(/codeOfConductViolation\.(\w+)\(/g)).map((m) => m[1]);
    assert.deepEqual(Array.from(new Set(calls)), ["count"], "reports-server.ts may only count conduct records");
    // The MCP admin KPI tool is admin-only (mcp-live-role-permissions) and reports the same counts.
    assert.deepEqual(importersOf("@/lib/reports-server").filter((path) => !ADMIN_ONLY.test(path)), ["lib/mcp/tools/admin.ts"]);
  });

  test("[INV:conduct-records-private] admin functions are used only by admin pages; members only ever get their own actioned notices", () => {
    for (const name of ["getOpenConductReports", "recordConductAction", "getOpenConductReportCount"]) {
      for (const path of importersOf("@/lib/conduct-server", name)) {
        assert.ok(ADMIN_ONLY.test(path) || path === "lib/admin-review-server.ts", `${path} uses ${name}`);
      }
    }
    assert.deepEqual(importersOf("@/lib/admin-review-server").filter((path) => !ADMIN_ONLY.test(path)), []);
    for (const name of ["getConductNoticesForUser", "getUnacknowledgedConductNoticesForUser"]) {
      assert.match(functionSource(conduct, name), /where: \{ reportedUserId: userId, actionTaken: \{ not: null \}/, `${name} must only return the member's own actioned notices`);
    }
    assert.match(functionSource(conduct, "acknowledgeConductNotice"), /if \(notice\.reportedUserId !== userId\) throw/);
    // Reporting a member tells the reporter nothing back but the new report's id.
    assert.match(read("app/api/conduct/report/route.ts"), /NextResponse\.json\(\{ id: report\.id \}, \{ status: 201 \}\)/);
    assert.match(read("app/api/admin/conduct/route.ts"), /requireRole\(\[Role\.admin\]\)/);
  });
});

// --- directory-opt-out-respected --------------------------------------------

describe("Directory opt-out", () => {
  test("[INV:directory-opt-out-respected] every Directory query (listing, search, mentions, recommendations) requires listInDirectory", () => {
    const members = read("lib/members-server.ts");
    const queries = callArgs(members, /db\.profile\.(?:findMany|findFirst|findUnique)/);
    assert.ok(queries.length >= 8, `expected the Directory's profile queries, found ${queries.length}`);
    for (const query of queries) {
      if (/where: \{ userId: viewerId \}/.test(query)) continue; // the viewer's own profile
      assert.match(query, /listInDirectory: true|\.\.\.visible\b/, `a Directory query skips listInDirectory:\n${query.slice(0, 200)}`);
    }
    assert.match(members, /const visible = \{\s*listInDirectory: true,/);
    // The Directory's API routes only go through members-server.ts.
    for (const path of SOURCES.filter((p) => p.startsWith("app/api/members/"))) {
      assert.doesNotMatch(read(path), /db\.(profile|user)\.find/, `${path} queries members directly`);
    }
  });

  test("[INV:directory-opt-out-respected] an unlisted member is removed from the search index", () => {
    const sync = functionSource(read("lib/search-index-sync.ts"), "syncProfileToIndex");
    assert.match(sync, /const eligible =\s*profile\?\.listInDirectory &&/);
    assert.match(sync, /if \(!eligible\) \{\s*await deleteProfileDocument\(userId\);\s*return;/);
  });
});

// --- drafts-no-side-effects -------------------------------------------------

describe("Drafts have no side effects", () => {
  test("[INV:drafts-no-side-effects] drafts are never put in the search index", () => {
    const sync = read("lib/search-index-sync.ts");
    assert.match(functionSource(sync, "syncEventToIndex"), /event\.publishedAt === null\) \{\s*await deleteEventDocument/);
    assert.match(functionSource(sync, "syncKnowledgeItemToIndex"), /item\.status === KnowledgeStatus\.published \|\| item\.status === KnowledgeStatus\.flagged/);
    assert.match(functionSource(sync, "syncAnnouncementToIndex"), /announcement\.sentAt !== null/);
    assert.match(functionSource(sync, "syncSurveyToIndex"), /survey\.status === SurveyStatus\.open \|\| survey\.status === SurveyStatus\.closed/);
  });

  test("[INV:drafts-no-side-effects] creating an event draft provisions no meeting and sends nothing", () => {
    const create = functionSource(read("lib/events-server.ts"), "createEvent");
    const effects = Array.from(create.matchAll(/\b(provisionEventMeeting|sendEventPublishEmails|createNotification|enqueue\w+|send\w+Email)\(/g));
    assert.ok(effects.length > 0);
    for (const effect of effects) {
      const before = create.slice(0, effect.index);
      const guard = before.lastIndexOf("if (!isDraft) {");
      assert.ok(guard >= 0, `${effect[1]} isn't behind if (!isDraft)`);
      const block = create.slice(guard, effect.index);
      const depth = (block.match(/\{/g) ?? []).length - (block.match(/\}/g) ?? []).length;
      assert.ok(depth > 0, `${effect[1]} runs outside the if (!isDraft) block`);
    }
    const save = functionSource(read("lib/events-server.ts"), "saveEventDraft");
    assert.doesNotMatch(save, /provisionEventMeeting\(|createNotification\(|send\w+Email\(|enqueue\w+\(/);
  });
});

// --- email-opt-outs-respected -----------------------------------------------

describe("Email opt-outs", () => {
  /** The opt-outs members can set, and the check every sender's caller must make. */
  const OPT_OUTS = {
    inbox: /notificationPreference\.find\w+\(\{\s*where: \{ userId[\s\S]{0,40}?type: NotificationType\.inbox_message, optedOut: true \}/,
    digest: /digestEmailOptedOut: false/,
  };
  /** Every email lib/email.ts can send. `optOut` names the setting that must stop it; the rest have no member opt-out. */
  const EMAIL_SENDERS: Record<string, { optOut?: keyof typeof OPT_OUTS; reason?: string }> = {
    sendApplicationConfirmationEmail: { reason: "confirms an application the person just sent" },
    sendDonationConfirmationEmail: { reason: "donation receipt" },
    sendDonationAdminAlertEmail: { reason: "alert to admins" },
    sendWelcomeEmail: { reason: "account invitation after approval" },
    sendEventRegistrationConfirmationEmail: { reason: "confirms a registration the person just made" },
    sendEventGuestInviteEmail: { reason: "to an external guest, not a member" },
    sendEventRegistrationReminderEmail: { reason: "reminder for a registration the person made" },
    sendEventAttendeeMessageEmail: { reason: "host message to an event's attendees; no opt-out offered" },
    sendAnnouncementEmail: { reason: "Board Announcement: the rule's one exception" },
    sendWeeklyDigestTeaserEmail: { optOut: "digest" },
    sendSurveyInviteEmail: { reason: "Board survey; no opt-out offered" },
    sendInboxMessageEmail: { optOut: "inbox" },
    sendGroupMessageEmail: { optOut: "inbox" },
    sendInboxReminderEmail: { optOut: "inbox" },
    sendMeetingRequestEmail: { reason: "meeting request lifecycle; no opt-out offered" },
    sendEventInviteEmail: { reason: "invitation to a restricted event; no opt-out offered" },
    sendEventAnnouncementEmail: { reason: "new community event; site-wide switch, no member opt-out offered" },
    sendRsvpConfirmationEmail: { reason: "confirms the member's own RSVP" },
    sendEventLifecycleEmail: { reason: "change to an event the member is in; no opt-out offered" },
    sendLibraryInviteEmail: { reason: "invitation to a restricted Library item; no opt-out offered" },
    sendLibraryLifecycleEmail: { reason: "status of the member's own submission" },
    sendReviewInviteEmail: { reason: "Peer Review invitation; no opt-out offered" },
    sendReviewLifecycleEmail: { reason: "status of the member's own review item" },
    sendTierUpgradeDecisionEmail: { reason: "decision on the member's own tier-upgrade request" },
    sendEmailChangeCodeEmail: { reason: "verification code the member just asked for to change their sign-in email" },
    sendEmailChangedNoticeEmail: { reason: "security notice to the old address after a sign-in email change" },
    sendEmailChangedConfirmationEmail: { reason: "security notice to the new address after an admin changes the sign-in email" },
    sendContactMessageEmail: { reason: "contact form message to admins" },
    sendContactMessageReplyEmail: { reason: "reply to the person who wrote in" },
    sendMeetingIntegrationAlertEmail: { reason: "alert to admins" },
    sendGuestHelloEmail: { reason: "to an external guest, not a member" },
  };

  test("[INV:email-opt-outs-respected] every email the app sends is classified, and each one with an opt-out is only sent after checking it", () => {
    const email = read("lib/email.ts");
    const senders = Array.from(email.matchAll(/^export async function (send\w+)\(/gm)).map((m) => m[1]);
    assert.deepEqual(senders.filter((name) => !(name in EMAIL_SENDERS)), [], "classify new emails in EMAIL_SENDERS");
    assert.deepEqual(Object.keys(EMAIL_SENDERS).filter((name) => !senders.includes(name)), [], "EMAIL_SENDERS lists emails that no longer exist");

    for (const [name, { optOut }] of Object.entries(EMAIL_SENDERS)) {
      if (!optOut) continue;
      const callers = filesMatching(new RegExp(`\\b${name}\\b`)).filter((path) => path !== "lib/email.ts");
      assert.ok(callers.length > 0, `${name} has no callers`);
      for (const path of callers) assert.match(read(path), OPT_OUTS[optOut], `${path} sends ${name} without checking the ${optOut} opt-out`);
    }
  });

  test("[INV:email-opt-outs-respected] opt-outs only exist for types whose emails are checked, and Board Announcements can't be muted", () => {
    const types = new Set(
      SOURCES.flatMap((path) => callArgs(read(path), /notificationPreference\.\w+/))
        .flatMap((args) => Array.from(args.matchAll(/NotificationType\.(\w+)/g)).map((m) => m[1])),
    );
    assert.deepEqual(Array.from(types), ["inbox_message"], "a new opt-out type needs its emails checked here");
    for (const path of SOURCES) {
      for (const args of callArgs(read(path), /notificationPreference\.(?:create|createMany|upsert|update|updateMany)/)) {
        assert.doesNotMatch(args, /board_announcement/, `${path} lets a member opt out of Board Announcements`);
      }
    }
  });
});

// --- sent-surveys-immutable -------------------------------------------------

describe("Sent surveys immutable", () => {
  const surveys = read("lib/surveys-server.ts");

  test("[INV:sent-surveys-immutable] questions and audience change only in createSurvey and in updateDraftSurvey, after a draft check", () => {
    const update = functionSource(surveys, "updateDraftSurvey");
    const check = update.indexOf('if (existing.status !== SurveyStatus.draft) throw new SurveyError(409, "Only draft surveys can be edited.");');
    assert.ok(check > 0, "updateDraftSurvey no longer refuses non-drafts");
    assert.ok(check < update.indexOf("db.surveyQuestion.deleteMany"), "the draft check must come before any write");

    const questionWrites = filesMatching(/surveyQuestion\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/);
    assert.deepEqual(questionWrites, ["lib/surveys-server.ts"]);
    assert.equal((surveys.match(/surveyQuestion\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/g) ?? []).length, 1);

    for (const path of SOURCES) {
      const text = read(path);
      for (const args of callArgs(text, /(?:db|tx)\.survey\.(?:update|updateMany|upsert)/)) {
        if (!/\b(questions|audienceMembers|audienceDonors|audienceEventRegistrants):/.test(args)) continue;
        assert.equal(path, "lib/surveys-server.ts", `${path} changes a survey's questions or audience`);
        assert.ok(update.includes(args), "only updateDraftSurvey may change a survey's questions or audience");
      }
    }
  });
});

// --- secrets-server-only ----------------------------------------------------

describe("Secrets stay on the server", () => {
  const resolve = (from: string, spec: string): string | null => {
    const base = spec.startsWith("@/") ? join(WEB, spec.slice(2)) : spec.startsWith(".") ? join(WEB, dirname(from), spec) : null;
    if (!base) return null;
    for (const candidate of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
      if (existsSync(base + candidate) && statSync(base + candidate).isFile()) return relative(WEB, base + candidate);
    }
    return null;
  };
  const runtimeImports = (path: string) => {
    const text = read(path);
    const specs = [
      ...Array.from(text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)).map((m) => m[1]),
      ...Array.from(text.matchAll(/^import\s+"([^"]+)"/gm)).map((m) => m[1]),
      ...Array.from(text.matchAll(/^export\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)).map((m) => m[1]),
      ...Array.from(text.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g)).map((m) => m[1]),
    ];
    return specs.map((spec) => resolve(path, spec)).filter((p): p is string => p !== null);
  };

  test("[INV:secrets-server-only] no code that reaches the browser reads a server environment variable", () => {
    const clientEntries = SOURCES.filter((path) => /^['"]use client['"]/m.test(read(path).slice(0, 200)));
    assert.ok(clientEntries.length > 50, `expected the client components, found ${clientEntries.length}`);
    const seen = new Map<string, string>();
    const queue = clientEntries.map((path) => [path, path] as const);
    while (queue.length > 0) {
      const [path, via] = queue.shift()!;
      if (seen.has(path)) continue;
      seen.set(path, via);
      for (const next of runtimeImports(path)) if (!seen.has(next)) queue.push([next, via]);
    }
    const leaks: string[] = [];
    for (const [path, via] of Array.from(seen)) {
      const names = Array.from(read(path).matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)|process\.env\[/g)).map((m) => m[1] ?? "[computed]");
      for (const name of names) {
        if (name.startsWith("NEXT_PUBLIC_") || name === "NODE_ENV") continue;
        leaks.push(`${path} reads process.env.${name} (bundled via ${via})`);
      }
    }
    assert.deepEqual(leaks, []);
  });

  test("[INV:secrets-server-only] next.config.mjs doesn't inline environment variables into the bundle", () => {
    const config = read("next.config.mjs");
    assert.doesNotMatch(config, /^\s*env\s*:/m);
    assert.doesNotMatch(config, /DefinePlugin|process\.env/);
  });
});

// --- uploaded-documents-download-only ---------------------------------------

describe("Uploaded documents download-only", () => {
  test("[INV:uploaded-documents-download-only] documents are served nosniff and as downloads; only image and video previews show inline", () => {
    for (const type of ["text/html", "application/pdf", "application/xhtml+xml", "application/octet-stream", "text/plain"]) {
      const headers = documentHeaders(type, "report.html");
      assert.equal(headers["X-Content-Type-Options"], "nosniff", type);
      assert.match(headers["Content-Disposition"] ?? "", /^attachment; /, type);
    }
    for (const type of ["image/png", "video/mp4"]) {
      const headers = documentHeaders(type, "clip");
      assert.equal(headers["X-Content-Type-Options"], "nosniff", type);
      assert.equal(headers["Content-Disposition"], undefined, type);
    }
    const tricky = documentHeaders("application/pdf", 'naïve "x".pdf')["Content-Disposition"];
    assert.equal(tricky, `attachment; filename="na_ve 'x'.pdf"; filename*=UTF-8''na%C3%AFve%20%22x%22.pdf`);
  });

  test("[INV:uploaded-documents-download-only] every route that serves an uploaded document uses those headers, and inline previews are only safe types", () => {
    const routes = SOURCES.filter((path) => path.startsWith("app/") && /getKnowledgeDocumentObject\(/.test(read(path)));
    assert.deepEqual(routes.sort(), ["app/api/library/document/[...key]/route.ts", "app/api/review-feedback/document/[...key]/route.ts"]);
    for (const path of routes) {
      const text = read(path);
      assert.match(text, /const headers = documentHeaders\(object\.contentType, attachment\.fileName\);/, path);
      assert.doesNotMatch(text, /"Content-Type": /, `${path} sets its own Content-Type`);
    }
    // The inline image/video exemption is safe only while uploads are limited to formats that can't run script.
    const storage = read("lib/storage.ts");
    const allowed = storage.slice(storage.indexOf("const ALLOWED_DOCUMENT_MIME_TYPES"), storage.indexOf("]);", storage.indexOf("const ALLOWED_DOCUMENT_MIME_TYPES")));
    for (const type of Array.from(allowed.matchAll(/"((?:image|video)\/[^"]+)"/g)).map((m) => m[1])) {
      assert.match(type, /^(image\/(jpeg|png|webp|gif|bmp)|video\/(mp4|webm|quicktime))$/, `${type} could render actively inline`);
    }
    assert.match(storage, /const ALLOWED_VIDEO_MIME_TYPES = new Set\(\["video\/mp4", "video\/webm", "video\/quicktime"\]\);/);
  });
});

// --- user-content-images-same-origin ----------------------------------------

describe("User content images", () => {
  test("[INV:user-content-images-same-origin] Library bodies are sanitized and keep only <img> tags pointing at our own image proxy", () => {
    const html = [
      '<p onclick="x()">Hi<script>alert(1)</script></p>',
      '<img src="/api/library/body-image/abc.png" onerror="x()">',
      '<img src="https://evil.example/pixel.png">',
      '<img src="//evil.example/pixel.png">',
      '<img src="data:image/png;base64,AAAA">',
      '<a href="javascript:alert(1)">bad</a><a href="https://example.org">ok</a>',
      '<iframe src="https://evil.example"></iframe><svg><image href="https://evil.example/x"/></svg>',
    ].join("");
    const clean = sanitizeKnowledgeItemBody(html);
    assert.deepEqual(Array.from(clean.matchAll(/<img [^>]*src="([^"]*)"/g)).map((m) => m[1]), ["/api/library/body-image/abc.png"]);
    assert.doesNotMatch(clean, /<script|onclick|onerror|javascript:|<iframe|<svg|<image/);
    assert.match(clean, /<a href="https:\/\/example\.org" rel="noopener noreferrer nofollow" target="_blank">ok<\/a>/);

    const library = read("lib/library-server.ts");
    assert.equal((library.match(/sanitizeKnowledgeItemBody\(input\.body \?\? ""\)/g) ?? []).length, 2, "create and update both sanitize the body");
  });

  test("[INV:user-content-images-same-origin] pasted-image tokens only render as <img> for our proxy paths; other images go through the no-referrer external image", () => {
    for (const prefix of PASTED_IMAGE_PROXY_PREFIXES) assert.match(prefix, /^\/api\/[\w/-]+\/$/);
    const linkify = read("lib/linkify.tsx");
    assert.match(functionSource(linkify, "renderImage"), /^function renderImage[^{]*\{\s*if \(!IMAGE_PROXY_PREFIXES\.some\(\(prefix\) => url\.startsWith\(prefix\)\)\) return null;/);
    assert.equal((linkify.match(/<img /g) ?? []).length, 2, "only renderImage's two <img> tags");
    const external = read("components/shared/external-image.tsx");
    assert.equal((external.match(/<img\b/g) ?? []).length, (external.match(/referrerPolicy="no-referrer"/g) ?? []).length);
    assert.match(read("lib/linkify-dom.ts"), /img\.referrerPolicy = "no-referrer";/);
    // Raw HTML is rendered only for sanitized Library bodies and our own JSON-LD.
    assert.deepEqual(filesMatching(/dangerouslySetInnerHTML=/).sort(), ["components/json-ld.tsx", "components/library/resource-preview.tsx"]);
  });
});

// --- guest-emails-private ----------------------------------------------------

describe("Guest emails private", () => {
  test("[INV:guest-emails-private] in a meeting, a guest is named by their guest name and identified by registration, never by email", () => {
    const token = read("app/api/events/[id]/meeting/token/route.ts");
    assert.match(token, /const name = user\?\.name \?\? status\.guestName \?\? "Guest";/);
    assert.match(token, /user\?\.id \?\? \(registrationId \? guestIdentity\(registrationId\) : `guest-\$\{randomUUID\(\)\}`\)/);
    assert.match(read("app/api/events/[id]/meeting/chat/route.ts"), /authorName: user\?\.name \?\? status\.guestName \?\? "Guest",/);
    for (const path of ["app/api/events/[id]/meeting/token/route.ts", "app/api/events/[id]/meeting/chat/route.ts", "app/api/events/[id]/meeting/guest-name/route.ts"]) {
      assert.doesNotMatch(code(path), /\.email\b/, `${path} handles a guest's email`);
    }
  });
});

// --- hours-survive-content-deletion -----------------------------------------

describe("Hours survive content deletion", () => {
  test("[INV:hours-survive-content-deletion] deleting content only unlinks its earn record; no code deletes ledger rows or earn records", () => {
    assert.deepEqual(filesMatching(/contributionLedger\.(delete|deleteMany)\(|contributionEvent\.(delete|deleteMany)\(/), []);
    const schema = read("prisma/schema.prisma");
    const model = (name: string) => schema.slice(schema.indexOf(`model ${name} {`), schema.indexOf("\n}\n", schema.indexOf(`model ${name} {`)));
    assert.doesNotMatch(model("ContributionEvent"), /onDelete: Cascade/);
    assert.doesNotMatch(model("ContributionLedger"), /onDelete: Cascade/);
    // The latest migration to define each content link leaves the ledger alone when the content goes.
    const migrations = readdirSync(join(WEB, "prisma/migrations")).filter((dir) => /^\d/.test(dir)).sort();
    const sql = migrations.map((dir) => readFileSync(join(WEB, "prisma/migrations", dir, "migration.sql"), "utf8")).join("\n");
    for (const fk of ["contribution_events_attendanceId_fkey", "contribution_events_knowledgeItemId_fkey", "contribution_events_reviewCommentId_fkey", "contribution_ledger_eventId_fkey"]) {
      const defs = Array.from(sql.matchAll(new RegExp(`ADD CONSTRAINT "${fk}"[^;]*;`, "g"))).map((m) => m[0]);
      assert.ok(defs.length > 0, `${fk} not found`);
      assert.match(defs[defs.length - 1], /ON DELETE SET NULL/, `${fk} no longer sets null on delete`);
    }
  });
});

// --- web-no-existence-leak --------------------------------------------------

describe("No existence leaks on the web", () => {
  test("[INV:web-no-existence-leak] [AC:130282a9:ac_12] content detail pages answer content the viewer can't see with notFound()", () => {
    const pages = [
      "app/(member)/library/[id]/page.tsx",
      "app/(member)/forums/[category]/[threadId]/page.tsx",
      "app/(member)/calendar/[eventId]/page.tsx",
      "app/(member)/review-feedback/[id]/page.tsx",
      "app/(member)/whats-new/announcements/[id]/page.tsx",
    ];
    for (const page of pages) assert.match(read(page), /if \(!\w+\) notFound\(\);/, page);
    assert.deepEqual(filesMatching(/\b(forbidden|unauthorized)\(\)/), [], "use notFound() so a hidden item looks missing");
  });

  test("[INV:web-no-existence-leak] no API GET handler answers 403, and file routes answer 404 when access is denied", () => {
    for (const path of SOURCES.filter((p) => p.startsWith("app/api/") && p.endsWith("/route.ts"))) {
      const text = read(path);
      const get = text.match(/export (?:async )?function GET[\s\S]*?(?=\nexport |\n*$)/);
      if (get) assert.doesNotMatch(get[0], /status: 403/, `${path}'s GET answers 403`);
    }
    for (const path of SOURCES.filter((p) => p.startsWith("app/api/") && /\[\.\.\.key\]\/route\.ts$/.test(p))) {
      for (const denied of Array.from(read(path).matchAll(/if \(!can\w+\([^)]*\)\)[^\n]*\n?\s*(?:\{\s*)?return ([^\n]+)/g))) {
        assert.match(denied[1], /status: 404/, `${path} denies access with something other than 404`);
      }
    }
  });
});
