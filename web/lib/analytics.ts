// Custom Umami events for the live-event notices (popup / phone drawer /
// top strip) so their effectiveness can be compared. Umami Cloud is cookieless
// and the script is only loaded when NEXT_PUBLIC_UMAMI_WEBSITE_ID is set
// (components/analytics.tsx), so `window.umami` is simply absent in dev and
// every call below is then a no-op. Never send personal data or event titles —
// just the surface, the state and the device class.

export type NoticeSurface = "popup" | "drawer" | "strip";
export type NoticeAction = "shown" | "click" | "collapse" | "dismiss";
export type NoticeDevice = "phone" | "desktop";

type UmamiWindow = Window & { umami?: { track?: (name: string, data?: Record<string, string | number | boolean>) => void } };

export function trackNotice(action: NoticeAction, surface: NoticeSurface, state: string, device: NoticeDevice) {
  try {
    (window as UmamiWindow).umami?.track?.(`live-notice-${action}`, { surface, state, device });
  } catch {
    // Analytics must never break the UI.
  }
}

const shown = new Set<string>();

/** "shown" fires once per (surface, notice key) per page load, not on every poll/re-render. */
export function trackNoticeShown(surface: NoticeSurface, key: string, state: string, device: NoticeDevice) {
  const id = `${surface}|${key}`;
  if (shown.has(id)) return;
  shown.add(id);
  trackNotice("shown", surface, state, device);
}

/** True for the buttons/links that are the notice's real action (not dismiss/snooze/collapse/"+N more"). */
export function isPrimaryActionTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target.closest("button, a") : null;
  return el !== null && !el.closest("[data-live-secondary]");
}

// Spotlight (PRD §4.19, docs/community-engagement-revamp.md §3.6).
// Only the cardKey *type* (its prefix, never ids), the career stage and
// small states/counts are sent — never member or item ids, names or titles.
export type SpotlightEvent =
  | "card-viewed"
  | "card-clicked"
  | "card-later"
  | "card-opted-out"
  | "need-help"
  | "can-help"
  | "introduced"
  | "followed"
  // The All feed's summary row (1.16); a chip's cardType is its rail kind.
  | "summary-shown"
  | "summary-opened"
  | "summary-chip"
  | "summary-dismissed";

/** Every Spotlight event, as Umami names it (spotlight-…): listed on /admin/community-engagement. */
export const SPOTLIGHT_EVENTS: { event: SpotlightEvent; meaning: string }[] = [
  { event: "card-viewed", meaning: "A card came into view (by card type; source tab = Spotlight tab, feed = the All feed's onboarding card)" },
  { event: "card-clicked", meaning: "A card's item, See all or button was tapped (by card type and source)" },
  { event: "card-later", meaning: "× on the All feed's onboarding or launch card: back on its next scheduled showing" },
  { event: "card-opted-out", meaning: "Don't remind me on an onboarding card" },
  { event: "need-help", meaning: "Need help? tapped" },
  { event: "can-help", meaning: "Can help? tapped" },
  { event: "introduced", meaning: "Send a hello / Welcome them sent (by card type)" },
  { event: "followed", meaning: "Follow tapped on a people card (by card type)" },
  { event: "summary-shown", meaning: "The All feed's Spotlight summary row was shown" },
  { event: "summary-opened", meaning: "A summary row slide was tapped (by rail kind: help, unanswered, people, mentors, new-members)" },
  { event: "summary-chip", meaning: "A summary row chip was tapped (by rail kind: help, unanswered, people, mentors, new-members)" },
  { event: "summary-dismissed", meaning: "The summary row was dismissed" },
];

export function trackSpotlight(
  event: SpotlightEvent,
  data: {
    cardType?: string;
    careerStage?: string | null;
    source?: string;
  } = {},
) {
  const payload: Record<string, string | number | boolean> = { careerStage: data.careerStage ?? "early_career" };
  if (data.cardType) payload.cardType = data.cardType;
  if (data.source) payload.source = data.source;
  try {
    (window as UmamiWindow).umami?.track?.(`spotlight-${event}`, payload);
  } catch {
    // Analytics must never break the UI.
  }
}

// Nasiha Wrap (PRD §4.21): the dashboard card and What's New row. Only where
// it was (surface) and whether the wrap is in pilot or live: never the wrap's
// id or title, the member, or any of their stats.
export type WrapEvent = "card-viewed" | "card-opened" | "card-dismissed";
export type WrapSurface = "dashboard" | "feed";

/** Every wrap card event, as Umami names it (wrap-…): listed on /admin/wraps. */
export const WRAP_EVENTS: { event: WrapEvent; meaning: string }[] = [
  { event: "card-viewed", meaning: "The wrap card came into view (by surface: dashboard or feed, and phase: pilot or live)" },
  { event: "card-opened", meaning: "See your wrap-up was tapped (by surface and phase)" },
  { event: "card-dismissed", meaning: "× on the wrap card: hidden on every device for that wrap (by surface and phase)" },
];

export function trackWrap(event: WrapEvent, data: { surface: WrapSurface; phase: "pilot" | "live" }) {
  try {
    (window as UmamiWindow).umami?.track?.(`wrap-${event}`, { surface: data.surface, phase: data.phase });
  } catch {
    // Analytics must never break the UI.
  }
}
