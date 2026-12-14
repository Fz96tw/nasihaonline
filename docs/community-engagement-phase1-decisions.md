# Community Engagement Phase 1: build decisions log

**Branch:** `community-engagement` · **Built:** 2026-12-10 · **Spec:** `docs/community-engagement-revamp.md` §3, PRD §4.19

> **Superseded in part (2026-12-12):** the Your Nasiha tile and list were removed and replaced by the Spotlight deck (PRD §4.19, spec §3). Sections 3–5 and 8–10 below describe the original build; the Need help forum (§7) and the Need help / Can help destinations (§6) still apply.

You asked me to build all of Phase 1 without checking in, and to log my decisions here for you to review. Each entry gives the decision, why I made it, and where it lives, so you can reverse any of them. Items marked **⚑** are the ones most worth a second look.

---

## 1. Open questions from PRD §11.27 that Phase 1 needed answered

| # | Decision | Why |
|---|---|---|
| 1.1 | Named it **"Your Nasiha"**, not "Community Hub" (§11.27a). | The spec's recommendation. It's only a label in `your-nasiha-tile.tsx` and `your-nasiha-list.tsx`. |
| 1.2 | **One tile per visit, at most 3 per day** (§11.27b). | The spec's recommendation. `TILE_DAILY_CAP` in `lib/engagement-cards.ts`. |
| 1.3 | Tiles appear on **What's New only** (§11.27c). | The spec's recommendation for Phase 1. |

I noted in PRD §11.27 that Phase 1 used these defaults. I did not mark them resolved, because the decisions are still yours.

## 2. Card rules where the spec left room

| # | Decision | Why |
|---|---|---|
| 2.1 ⚑ | **The meeting-request key includes the latest negotiation step**: `meeting-request:{id}:{latestMessageId}`, not just `meeting-request:{id}`. | Otherwise a counter-proposal after a dismissed tile could never pop up, even though it's a new thing waiting on the member. This matches the spec's own rule that "a new item has a new key". |
| 2.2 | "Meeting request to answer" covers **every state where it's the member's turn**: pending (recipient), rescheduled (sender), and both reschedule-of-an-accepted-meeting states. The title changes with the state ("asked to meet with you" / "suggested other times" / "proposed a new time"). | "A received request is pending" would miss half the cases where the member is blocking the other person. The turn rule copies `resolveMeetingRequest`. Only `directory` meetings count, not Quick Recording rooms, like the dashboard. |
| 2.3 | **"Your next event" key** is `next-event:{seriesId}:{occurrenceStart}`. | Gives each session of a recurring event its own tile. A bare event id would pop up only once for the whole series. |
| 2.4 | "Your next event" uses the **soonest** RSVP'd or hosted event starting in the **next 24h** and **not yet started**. Only one such card is built. | An event already in progress is covered by the floating session reminder. |
| 2.5 ⚑ | **"Someone could use your help"**: only items new since the last visit may **pop up**, but the **list** keeps matching items from the **last 14 days**, at most **3**, newest first. | With "since last visit" only, an item that lost the pop-up slot to a higher-priority card would vanish from the list at the next visit, before the member saw it. 14 days and 3 cards are my numbers: `HELP_LIST_WINDOW_MS` and `HELP_CARD_LIMIT` in `lib/engagement-cards-server.ts`. |
| 2.6 | A first-ever visit (no `lastWhatsNewVisitAt`) treats the **last 7 days** as "new". | A member's first visit would otherwise have no baseline. |
| 2.7 | **Help matching**: a thread's or review call's category matches when its name equals (case-insensitive) one of the member's interest-area labels, free-text `expertiseAreas`, or tagged skill names. | Category names are the interest-area labels (seed, memory note). The spec says interests *and* expertise, so expertise counts too. |
| 2.8 | A help card is skipped if the member **already replied** in the thread, already offered on the review call, or is **already invited** to that review. | "Hasn't already offered". An invited member already gets the review's own notification. |
| 2.9 | **People to meet**: picks the member's interest area with the **most** matching members (ties go to the member's own order of interests). Lists up to 3 names and links to `/members?openTo=…&interest=<that area>`. Only for Directory-tier members, and hidden while the §4.3 profile banner shows. | The spec gave the key shape but not which interest to choose. Friend-tier members can't use the Directory, so the card would dead-end for them. |
| 2.10 | **Pending Knowledge Hours** is one card for all pending entries. It shows the oldest and "and N more", keyed on the newest entry. | Matches the spec's key `pending-confirmations:{newestEntryId}`. |
| 2.11 | **Review volunteers** title: "{name} offered to review" for one offer, "N members offered to review" for several. | Copy choice. |

## 3. Onboarding and launch tiles

| # | Decision | Why |
|---|---|---|
| 3.1 ⚑ | A **showing is counted when the tile pops up**, not when it's dismissed. The client posts `shown`, which increments `showCount` and sets `lastShownAt`. | The spec counts a primary click without finishing as a showing, and a member who navigates away without dismissing has still seen it. Counting on show covers both. Dismissing then writes nothing more for these tiles. |
| 3.2 | **Onboarding tiles stay in the list** while their condition holds and the member hasn't opted out, even after their pop-up showings run out. They sit at the **top** of the list. | The spec says pending onboarding goes at the top. Dropping it once pop-ups stop seemed wrong for a list members open on purpose. |
| 3.3 | The **launch tile waits** while a welcome or intro tile still has showings left. Once those finish, or the member opts out, it may pop up. | This is how I read "they never get onboarding tiles back to back". |
| 3.4 | **"Introduce yourself"** goes to `/post/new?intro=1`. That pre-fills the headline "Hello from a new member" and the body "Hi, I'm… I work in… I'm hoping to learn about…", and posts to General. | The spec gave the starter text. The headline is mine. A restored local draft still wins over the starter. |
| 3.5 | "Has posted" means any forum thread (not counting Inbox group messages) or forum post they authored. | Posts from `/post/new` are forum threads, so they count. |
| 3.6 ⚑ | The **launch tile is started from a new admin page**, **Admin → Community Engagement** (`/admin/community-engagement`). It has **Start now / Restart now / Stop** buttons, which set `SiteSettings.helpButtonsLaunchedAt`, and each change is logged to the admin Activity Log. **Until an admin clicks Start, no launch tile shows.** | The spec wants the 60 days to start when the feature is actually switched on. A migration or seed default would start the clock on deploy. **To do after you deploy:** start it when you're ready. |
| 3.7 | Clicking **Need help? / Can help? anywhere** (the list, the + menu, or the tile itself) ends the launch tile (`acted`), but only while it's running. | "Stops when they click either button." Recording `acted` before launch would hide the tile from those members later. |
| 3.8 | "Don't remind me" removes the tile from the list too. | The spec says it never pops up *or appears in the list* again. |

## 4. Tile behaviour

| # | Decision | Why |
|---|---|---|
| 4.1 | Built on the **Radix Dialog primitive directly**, with the same package as `components/ui/dialog.tsx`, rather than shadcn's `DialogContent`. | `DialogContent` hard-codes its own centring transform and slide/zoom keyframes, which fight a drag transform. I centre with a flex wrapper and put the swipe transform on an inner element instead. Focus trap, Esc and return-focus behave as in the shadcn dialog. |
| 4.2 | Focus goes to the **primary button** on open. For the launch tile that's the first of Need help? / Can help?. | Spec. Verified in a headless browser: the focused element was "Respond →". |
| 4.3 | **Swipe**: touch and pen only, never the mouse. It must move 8px before it counts as a drag. It dismisses past 30% of the tile's width or height, or on a flick faster than 0.6 px/ms. A shorter drag springs back. The tile tilts slightly as it moves and flies off the way it was thrown. | Spec, plus small constants (`DRAG_SLOP_PX`, `SWIPE_FLICK_SPEED`). Verified with a scripted touch swipe on a 390px viewport. |
| 4.4 | If **storage is blocked** (e.g. some private modes), the tile **doesn't show**. | Better to fail closed than pop up on every visit with no limit. |
| 4.5 | The daily-cap cookie lives 2 days and carries its own date, so it resets on the member's local date as the spec says. | Spec. |
| 4.6 | **"+N more in Your Nasiha"** counts every other card in the list, not just other pop-ups. Clicking it closes the tile and opens the list. It counts as a dismissal, so that tile won't pop up again. | The link points at the list, so the list's count is the honest number. |
| 4.7 | The tile and list button show only when no search is active. The **tile** also needs no type filter, but the **list button** stays visible with a type pill selected. | Spec: tile on the plain browse view only. The list is on demand, so there's no reason to hide it under a filter. |
| 4.8 | Card times (proposed meeting times, event start) are formatted **in the browser**, in the member's own time zone. | Same reason as `LocalDateTime`: the server runs in UTC. |

## 5. Your Nasiha list

| # | Decision | Why |
|---|---|---|
| 5.1 | A **popover on ≥640px** screens and a **bottom sheet below that**, switched by `matchMedia`. The popover is capped to the space below the button and scrolls as a whole. | Spec. The first screenshot showed the popover running off the bottom of a 860px-tall window, so I fixed it and re-checked. |
| 5.2 | The **launch card in the list** shows the two Need help? / Can help? buttons, as on the tile. | It has no single action. |
| 5.3 | Clicking a **list card's action** counts as "acted", the same as on the tile. | Spec §3.5 doesn't distinguish where the click happened. |
| 5.4 | The cards load in their own `<Suspense>` boundary and are handed to a client provider. The list button shows "Loading…" until they arrive. | Spec: a slow card query must never delay the feed. One provider also lets the tile's "+N more", the list and the + menu share state. |

## 6. Need help / Can help destinations

| # | Decision | Why |
|---|---|---|
| 6.1 | **Find a mentor** → `/members?openTo=mentoring&interest=<all the member's interests>`. **Members looking for guidance** → the same with `being_mentored`. | Spec. `?interest=` takes a comma-separated list and matches **any** of them, the same as the Directory's own interest filter. |
| 6.2 | `/members` applies `?openTo=` / `?interest=` **only when they're present**, by **replacing** the filter store's contents once on arrival. Invalid values are dropped. | A plain `/members` visit keeps whatever the member last filtered. A link that asks for specific filters should get exactly those. |
| 6.3 ⚑ | **Open review calls** → `/review-feedback?tab=seeking`. I added `?tab=` support to the review dashboard: the tabs were local state with no URL param. | The spec named `/review-feedback`, "showing items with seekingReviewers". |
| 6.4 | **Let members know you can help** → `/profile#open-to`. **Add your interests** → `/profile#interest-areas`. I added those anchors to the profile form. | Spec: "scrolled to the field". |
| 6.5 | The + menu entries **Get help / Offer help** sit **first** in the menu and open the choices as a dialog. | They're the new headline actions. They only appear where the Your Nasiha provider exists, which today means What's New. |

## 7. Need help forum and feed

> **Superseded 2026-12-13:** the Need help forum was retired; help requests are now a flag on any thread (PRD §4.13). The rules below (category required, never invite-only, visible to everyone in General) apply to help requests.

| # | Decision | Why |
|---|---|---|
| 7.1 | The forum is **created by the seed** (`FORUMS` in `prisma/seed.ts`, slug `need-help`, display order 10, after From the Web). The seed runs on every container start, so **prod gets it on the next deploy**, and you don't need to create it in the forum admin. | The spec said seed plus forum admin. The seed already does it. To move it up the `/forums` list, change `displayOrder` in the forum admin. The seed's upsert won't overwrite it. |
| 7.2 ⚑ | A Need help post **can't be invite-only**. The composer hides the Visibility control and shows a note, and the server refuses `invited` with a message pointing to direct messages. | The spec says these threads are visible to everyone to reach as many helpers as possible. An invite-only help request is a direct message. |
| 7.3 ⚑ | The required field is labelled **"Tags (required)"** on `/post/new` and "Topics (required)" on the forum composer, **not "Category"**. | On `/post/new` the forum picker is already labelled "Category", so a second "Category" would be confusing. It's the same `ForumThreadCategory` field the spec means. |
| 7.4 | The required-tag rule runs **in the submit handler and on the server**, not in the shared Zod schema. | Your memory notes warn that conditional Zod rules on shared create/edit schemas have silently blocked saves before. The server check is the real guard. |
| 7.5 | The feed row: "{name} **is asking for help**" on the thread's own row (not its reply rows), the "Forum" badge swapped for a **Help wanted** badge, and a **Help out** label in the row footer. | Feed rows have no separate reply button and the whole row is a link, so "Help out" is a label inside the link rather than a nested link. |
| 7.6 | **Help wanted pill** (`?type=help`) sits right after **Forum**, since Announcement and Survey come between Forum and Peer Review in the existing order. In search mode it shows only when Need help threads match. | The spec said "between Forum and Peer Review". Right after Forum keeps it next to its parent type. |
| 7.7 | "Only my communities" needed **no change**. The Need help forum has no category, so the existing feed and forum gates already show it to everyone. Thread categories are used only for matching. | I checked `forumWhere` in `lib/feed-server.ts`: it never filters on `ForumThreadCategory`, so no community gate leaks in through categories (§11.27i). |

## 8. Data, API, analytics

| # | Decision | Why |
|---|---|---|
| 8.1 | One migration, `20261210120000_engagement_card_states`, which adds `engagement_card_states`, `users.lastWhatsNewVisitAt` and `site_settings.helpButtonsLaunchedAt`. All additive. | Spec §3.5. |
| 8.2 | Card actions go through **`POST /api/me/engagement-cards`** (`{ cardKey, action }`, Zod-validated, always the signed-in member's own row), not a server action. The client sends them with `fetch(..., { keepalive: true })`, so navigation never waits. | The rest of the app uses CSRF-checked API routes rather than server actions, and the route-rules invariant tests cover them. |
| 8.3 | A dismissal **never downgrades** `acted` or `opted_out`. `shown` is ignored for event cards. | Spec: "a later acted overwrites an earlier dismissed", not the other way round. |
| 8.4 | `lastWhatsNewVisitAt` is written when the cards are computed, at most every 30 minutes, after reading the previous value. | Spec. |
| 8.5 | I did **not** build pruning of rows older than 180 days. | The spec says "can be pruned". Nothing needs it yet, and it's a small worker job to add later. |
| 8.6 | Umami events `your-nasiha-tile-shown / -tile-clicked / -tile-dismissed / -tile-more-clicked / -list-opened / -need-help / -can-help`. Each carries `cardType` (key prefix only, never ids), `careerStage`, `method` (`x`/`scrim`/`esc`/`swipe`/`opt-out`) where relevant, and `source` (`tile`/`list`/`compose`). A click on a list card is sent as `tile-clicked` with `source: list`. | Spec §3.6, plus `source` so the list and the tile can be told apart. |

## 9. Not built in Phase 1

- **"New circle for you"**: blocked until circles exist (§4.17), as the spec says.
- The **resolved state** for Need help threads (`ForumThread.resolvedAt`): deferred by the spec.
- **Phase 2 (Knowledge Exchange)**: not started, per the spec.

## 10. How it was verified

- `npm run test:all`: type check, lint, and all unit and DB tests against the scratch database. **214 pass, 0 fail.** The 1 skipped test was already skipped before this branch.
- New tests:
  - `lib/engagement-cards.test.ts`: 18 unit tests covering selection, list rules, the schedules, the daily cap and the Need help / Can help links.
  - `lib/engagement-cards.db.test.ts`: 6 DB tests covering the meeting-request and help cards, expert priority, pop-up vs list-only, dismiss / acted / hidden persistence, onboarding showings and opt-out, the visit stamp, and the required tag / no invite-only rules for Need help.
- **In a browser:** a dev server on port 3017 against the scratch DB, with a throwaway Clerk user. Screenshots at desktop 1280px and mobile 390px confirmed:
  - the tile;
  - focus on the primary button;
  - Esc closes it;
  - no second tile on reload;
  - a touch swipe dismisses it;
  - the list popover and the bottom sheet;
  - the Need help? choices;
  - the Help wanted pill and feed row;
  - `/post/new?forum=need-help`.

  The Clerk user was deleted afterwards. Its webhook had briefly created a `users` row in the homelab `nasiha` DB, which the delete webhook then removed. I checked that no announcement or notification was created there.
