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

// Your Nasiha tiles (PRD §4.19, docs/community-engagement-revamp.md §3.6).
// Only the cardKey *type* (its prefix, never ids) and the career stage are sent.
export type YourNasihaEvent =
  | "tile-shown"
  | "tile-clicked"
  | "tile-dismissed"
  | "tile-more-clicked"
  | "list-opened"
  | "need-help"
  | "can-help";

export function trackYourNasiha(
  event: YourNasihaEvent,
  data: { cardType?: string; careerStage?: string | null; method?: string; source?: string } = {},
) {
  const payload: Record<string, string> = { careerStage: data.careerStage ?? "early_career" };
  if (data.cardType) payload.cardType = data.cardType;
  if (data.method) payload.method = data.method;
  if (data.source) payload.source = data.source;
  try {
    (window as UmamiWindow).umami?.track?.(`your-nasiha-${event}`, payload);
  } catch {
    // Analytics must never break the UI.
  }
}
