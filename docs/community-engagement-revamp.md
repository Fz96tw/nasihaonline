# Community Engagement Revamp — Spotlight + Knowledge Exchange

**Status:** Accepted into `PRD.md` §4.19 (Phase 1) and §4.20 (Phase 2), 2026-12-10. Open decisions tracked in PRD §11.27. Phase 1 built 2026-12-10 as "Your Nasiha" tiles, then reworked into the Spotlight deck 2026-12-12, then into the Spotlight tab with inline cards 2026-12-14 (§3); build decisions in `docs/community-engagement-phase1-decisions.md`
**Date:** 2026-12-09
**Supersedes:** the earlier chat notes in this file, and this spec's earlier drafts (an always-visible panel above the feed, then a corner tile). The notes also floated making `/dashboard` the landing page and renaming What's New to "Discussions"; that idea was rejected (see §8).

---

## 1. Summary

What's New (`/whats-new`) stays the page members land on after signing in. Its **Spotlight** tab shows people and questions in the member's field (members looking for help, unanswered questions, members who share their interests or expertise, new members) as sideways-scrolling rails, and the All feed carries a Spotlight summary row and, when one is due, a single onboarding card. Nothing floats over the feed (the pop-up deck was retired 2026-12-14, §3.1). It never repeats what the bell already says. The two headline actions, **Need help** and **Can help**, live in the existing **+** (compose) menu.

The work comes in two phases:

1. **Phase 1, the Spotlight.** Built mostly from data and queries that already exist (`components/dashboard/*`, notifications, Directory). No new feature domain.
2. **Phase 2, Knowledge Exchange.** A new open-request flow: a member posts a need, matching members offer to help, the requester accepts an offer, and the two continue in a meeting request or inbox thread that already earns Knowledge Hours. Modeled on the Peer Review volunteer flow (`ReviewItem` + `ReviewVolunteerOffer`).

## 2. Goals and non-goals

**Goals**
- Shift members from reading the feed toward exchanging knowledge, without taking away the feed they know.
- Put people and questions in front of members that they would not otherwise find, without interrupting their reading and never repeating the bell.
- Make asking for help and offering help easy to find from anywhere on the feed.

**Non-goals**
- Changing the post-sign-in redirect. It stays `/whats-new` (`NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL`, `accept-invite` `forceRedirectUrl`).
- Renaming What's New, or removing or reworking `/dashboard`. The dashboard stays as the full view.
- Real-time pop-ups. Spotlight cards are chosen when the page loads; there is no live push (no realtime infrastructure, PRD §8).
- ML-based recommendations. Phase 1 matching is rule-based.
- Changes to the "This week" events strip. It stays exactly as it is today.

## 3. Phase 1 — Spotlight

*Revised 2026-12-12.* The first build (2026-12-10) floated a "Your Nasiha" tile for events that concerned the member: hours to confirm, meeting requests, review volunteers, an event starting soon, with a list of every card behind a filter-row button. Every one of those events already raises a bell notification or shows in the This week strip, so the tile mostly repeated them. The tile, the list and the button were removed, and the Spotlight below replaced them. The earlier design is in this file's git history.

### 3.1 The pop-up deck (2026-12-12 to 2026-12-14, retired)

From 2026-12-12 the Spotlight was a deck of up to 4 cards that floated in mid-scroll (after the 8th feed row or 30 seconds), as a bottom sheet on phones and a non-modal corner pop-up on desktop, at most once a local day with a backoff after ignored decks (`User.spotlightShownAt`, `User.spotlightIgnoredStreak`), held while an event was live, plus a ✨ filter-row button that opened it on demand. Objective 1.14 (2026-12-14) retired it all: interrupting the feed wasn't worth it once the Spotlight tab (§3.3a) gave the cards a home. Removed: `spotlight-deck.tsx`, `spotlight-loader.tsx`, the ✨ button, `POST /api/me/spotlight`, the pacing columns (migration `20261214180000_drop_spotlight_deck_pacing`), the mid-scroll trigger, and the `spotlight-deck-shown` / `-deck-closed` events. The full design is in this file's git history.

### 3.2 The onboarding card in the All feed (1.14)

- When an onboarding or launch card is due (§3.5), `SpotlightNudgeLoader` renders it as **one card at the top of the All feed**, after the This week strip and before the first row, only on the plain browse view (`summaryRowAllowed`: no search, no type filter). At most one: `selectNudge` keeps the old order (welcome → intro → interests → launch) and schedules. It is plain page content (`SpotlightNudge`, `data-spotlight-nudge`), no dialog or sheet.
- `getSpotlightNudge` runs only the onboarding queries (site settings, the member's posts and threads, card states), never the discovery ones, so it stays cheap on every feed load. It loads in its own Suspense boundary through `loadNudgeOrNone`; a failure logs and renders nothing, and the feed is unaffected.
- Controls: × (`aria-label="Later"`) hides it and records a showing (`shown`), so it returns on its next scheduled showing or never after the last. The action chip (e.g. Finish my profile) records a showing and `acted` and navigates; "Don't remind me" records `opted_out`. On the launch card, Need help? / Can help? (primary by career stage) record `acted`, which ends the card, and open the same choices as the + menu (`HelpChoicesDialog`).
- Analytics: `spotlight-card-viewed` (once on mount), `-card-clicked`, `-card-later`, `-card-opted-out`, `spotlight-need-help` / `-can-help`, all with `source: feed`, card type and career stage only.
- **Send a hello** and the people cards now live on the tab's rails (§3.3a): one tap posts to `POST /api/me/spotlight/introduce`; the server sends, as the signed-in member, "Hi {first name}, I'm {name} and we share an interest in {up to 3 shared}. Nice to see you in the community!" (subject "Hello from a fellow NASIHA member"), refusing (404) anyone the card couldn't offer, (409) a member already in touch, and more than 10 an hour (429). Members already in touch get "See last message" instead.

### 3.3 The cards

The discovery cards, one per kind, in this order (the tab's rails, §3.3a); onboarding and launch cards are §3.5:

1. **Members looking for help** — help requests (§3.4.1) and open peer-review calls (`seekingReviewers`) from the last 14 days whose categories match the member's interest areas, expertise or skills. A review call also matches on the expertise it asks for (`ReviewItemSkill`, added 2026-12-13), and that skill is the one the card names. Never their own, ones they already replied to or volunteered for, or ones they were invited to review. If fewer than 10 match inside the 14 days, older ones still open fill the list up to 10, newest first (1.17, 2026-12-14), so an August review call that never got reviewers isn't lost on a quiet site. Since 1.18 (2026-12-14) items outside the member's field show too, after the in-field ones, without a field in their line, each group windowed separately; a member with no interests or skills sees the whole list. Key `help:{first id}`.
2. **Unanswered questions** — forum threads from the last 14 days in the member's field, open to the whole community, that nobody but the author has posted in, topped up to 10 with older unanswered ones the same way (1.17), and, since 1.18, followed by every other unanswered question outside the member's field. Never event, Library or article discussion threads, never invite-only or group-message threads, and never a forum the member can't open. Key `unanswered:{first id}`. Since 1.21 (2026-12-16): the window is `DISCOVERY_WINDOW_DAYS` = 60 for both rails; `unansweredThreadIds` finds candidates with one `$queryRaw` (`NOT EXISTS` a live post by anyone but the author, newest 500) before the Prisma filters, replacing the 150-thread scan; the help rail's two queries take `HELP_CANDIDATES` (500). The rails ask for `RAIL_UNANSWERED_MAX_ITEMS` (50) questions; `railOnScreen` shows the first `RAIL_MAX_ITEMS` (12) until "Show N more questions", and `railFooter` gives the last row (`more` / `done` → `ASK_QUESTION_HREF` / the card's See all). The unanswered card has no `seeAll`. `spotlightNewItems` counts only each rail's on-screen part; the pane records revealed questions on expand and keeps `expanded` in its Back cache. Since 1.22 (2026-12-16): `waitingThreads` replaces `unansweredThreadIds` — one `$queryRaw` keeping threads with at most `MAX_OTHER_PARTICIPANTS` (2) distinct live posters besides the author and no live post by the viewer, returning each thread's `others` count; `waitingFirst` puts `others === 0` before the rest (each group `fieldFirst`). `unansweredRailTitle` says "N conversations are waiting for a reply", the body "Your reply could be the one that helps.", and the summary chip "N waiting".
3. **Members who share your interests or expertise** — Directory members sharing an interest area or skill, scored by overlap. Students and early-career members see members open to mentoring first; experts see members open to being mentored first. Ties rotate weekly. Key `people:{ISO week}`; "See all" opens `/members?interest=…`.
4. **New members** — first signed in during the last 30 days (`NEW_MEMBER_WINDOW_DAYS`, the Directory's New members window; 14 days and "in your field" until 2026-12-16), whether or not they share an interest. Key `new-members:{newest id}`. They are left off card 3, so nobody appears twice.

People cards (3, 4) only ever name Directory-listed, unsuspended members of a Directory tier; they need the viewer to be of a Directory tier too, and wait until the §4.3 profile banner is gone. A card's key carries the newest item's id (or the week), so new content makes a new card.

**Never in the Spotlight:** anything the bell or the This week strip already shows — meeting requests, hours to confirm, review volunteers, events starting soon, unread messages.

### 3.3a The Spotlight tab (2026-12-14, objective 1.13)

The discovery cards live in a pane of their own, so members can browse them whenever they like (until 1.14 the pop-up deck showed them too):

- What's New's toggle is **All | Following | Spotlight** for every member outside search; members who follow nobody get **All | Spotlight**.
- The pane is a stack of **rails**, one sideways-scrolling row per card kind with something to show: Can you help?, Waiting to hear from you, Start a conversation, Greet new members. Each holds up to 12 items or members (`RAIL_MAX_ITEMS`), built by the deck's own queries (`discoveryCards` in `lib/spotlight-server.ts`), so matching and visibility are identical.
- Rows snap to each card; on phones each card is about 85% of the width so the next one peeks in; mouse and trackpad screens get ‹ › arrows; each row ends with a See all card. Rails carry `data-no-swipe`, so swiping a rail never switches panes.
- Cards keep their actions: Offer help / Volunteer to review / Reply (open the thread or review), Send a hello (Welcome them on Greet new members) or See last message, and Follow, in place.
- `/whats-new?view=spotlight` opens the pane. Switching panes keeps `?view=` in the address bar.
- **Filter pills (1.19, 2026-12-14):** with two or more rails on screen, a wrapping row of pills sits above the list: All, then each rail's heading in rail order (`railFilterPills`). A pill shows only its rail (`visibleRails`); the choice lives in `?rail=<kind>` (`RAIL_PARAM`, `spotlightHref`), read back by `railFromLocation` (which also accepts the older `#help`-style hashes) each time the pane is shown and on each summary-row request, and dropped when the member switches panes. `activeRailFilter` falls back to All for an unknown kind or one with no rail. A pill carries the new dot when the summary's counts (from before the pane opened) had new items of that kind, until it is chosen. Items are posted as seen per rail, once that rail has been on screen, so a filtered-out kind stays new. Rails keep their 12-item limit when filtered.
- Loaded from `GET /api/me/spotlight` on first opening the pane. Read-only. Opening the pane records its cards as seen and tracks `card-viewed` with `source: tab`. Empty: "Add more interests". Failed: "Try again", inside the pane only.
- **New-items dot (1.15):** the Spotlight pill gets an orange dot (screen readers hear "Spotlight, new items") while the member's rails hold anything they haven't had on screen. When the pane loads, it posts the items it shows to `POST /api/me/spotlight/visit`, stored per member in `SpotlightSeenItem` (kind + item id, `seenAt` refreshed each visit, rows unseen for 90 days pruned); that clears the dot on every device. `getSpotlightNewCounts` (counts per kind, from the member's own rails, so visibility rules hold) backs `GET /api/me/spotlight/new`, which the pill fetches after the feed renders; a failure just means no dot. Members already in an Inbox conversation never count as new.
- **Summary row in the All feed (1.16):** `SpotlightSummaryRow` sits once after the 5th All feed item (`summaryRowIndex`, via `FeedList`'s `insertAfter`), only on the plain browse view (`summaryRowAllowed`: no search, no type filter). It shows "Spotlight for you", up to three faces, the top new item in words (`summaryContent`: help request, then unanswered question, then new member, then shared interests), a chip per kind (`summaryChips`), Open Spotlight and ×. `GET /api/me/spotlight/new` now returns `getSpotlightSummary`, which feeds both the dot and the row from one fetch (shared through `SpotlightSummaryContext`). Chips set `?rail=` and switch to the pane, which shows that rail on its own (`railRequest`; since 1.19, before which they set a hash and scrolled). Dismiss posts `opted_out` for `summaryKey(counts, newItems)`, so it holds on every device until the counts or the new items change. Umami: `spotlight-summary-shown` / `-opened` / `-chip` (cardType = rail kind) / `-dismissed`; all Spotlight events are listed on `/admin/community-engagement` (`SPOTLIGHT_EVENTS`).
- **Summary row carousel (1.20):** the row now shows whenever the summary loaded (`showSpotlightSummary`: slides or an empty Spotlight, unless dismissed) and no longer hides once the pane is opened (`useSpotlightSummaryData` always fetches; only the pill's dot and the chips' new dots go). `summaryContent` returns `slides` (one `SummarySlide` per rail with anything: its top new item, else its top item; author-less items as "A member"; new kinds first), `totals` and `empty` in place of `top`/`avatars`. `summaryChips(summary)` gives one chip per slide, in slide order, counting new items (with `hasNew`) or the rail's total. The row crossfades slides stacked in one grid cell every `SUMMARY_SLIDE_MS` (3 s, `nextSlideIndex`), and `carouselRotates` holds it with one slide, reduced motion, mouse hover, focus inside, or off screen (IntersectionObserver). The heading is "Spotlight · <eyebrow>"; a stretched link over the slide, and each chip, opens the pane at the top under All (they opened it filtered to their kind until 2026-12-16); the chip on screen is filled (`aria-current`). It reuses the rails' `SpeechBubble` and `BUBBLE_LINE`. Dismissal: `getSpotlightSummary` reads the member's `opted_out` states with the `spotlight-summary:` prefix from the last `SUMMARY_DISMISS_DAYS` (3) days, and `summaryDismissed` hides the row for an exact key match, or for any of them while nothing is new. An empty Spotlight shows the add-interests slide (`ADD_INTERESTS_HREF`). `spotlight-summary-opened` carries the slide's kind.
- **Pop-up retired (1.14):** the automatic deck and ✨ button are gone (§3.1); onboarding and launch cards are inline in the All feed (§3.2).

### 3.4 Need help / Can help

- **Compose (+) menu:** **Get help** and **Offer help** entries open the Need help / Can help choices. They are the buttons' only permanent home.
- **Launch card:** the Spotlight's launch card (§3.5) carries both buttons while the launch runs. For students and early-career members Need help? is styled as the primary button; for experts, Can help? is.

**Need help / Can help destinations in Phase 1** (before Knowledge Exchange exists). These point at existing routes, so the buttons are useful from day one and Phase 2 can retarget them later:

- **Need help?**
  - Find a mentor → `/members?openTo=mentoring` (pre-filtered on the member's interest areas)
  - Request a peer review → `/review-feedback/new`
  - Request a 1-1 meeting → `/inbox/new?mode=meeting`
  - Ask the community → `/post/new?help=1`, a post in General with "I'm asking for help" ticked (§3.4.1; was the Need help forum until 2026-12-13)
- **Can help?**
  - Open review calls → `/review-feedback`, showing items with `seekingReviewers`
  - Members looking for guidance → `/members?openTo=being_mentored`
  - Let members know you can help → `/profile`, scrolled to the `openTo` field (adds `mentoring`)

`/members` currently reads only `?pane=` from the URL, so it can't be linked to with a filter already applied. Supporting `?openTo=` and `?interest=` there is part of Phase 1.

#### 3.4.1 The Need help forum and the Help wanted pill

> **Changed 2026-12-13:** help requests became a flag on any thread (`ForumThread.isHelpRequest`, an "I'm asking for help" checkbox under the post text), and the Need help forum was retired: its threads moved to General, still flagged, and old `/forums/need-help` links redirect. Everything below that says "Need help thread" now means "help request". The forum description is kept for history. **2026-12-14:** a help request can also name optional skills (Skill catalog, `ForumThreadSkill`), matched before its categories on the Spotlight help card, as peer review's "Expertise you'd like from reviewers" is.

Phase 1's public way to ask for help is an ordinary forum, rather than a new data type.

- **The forum.** A new `Forum`: name "Need help", slug `need-help`, `categoryId: null`, so it is open to every member, like General. It is added to the seed's `FORUMS` list and created on prod through the existing forum admin. It appears on `/forums` like any other forum, and members can follow it (`ForumFollow`) to be notified of new requests.
- **Posting.** `/post/new` learns a `?forum=<slug>` param that pre-selects the "Post to" chip; today the page always defaults to General. When the destination is Need help:
  - the **Category chip is required**. The seeded forums are organized by field, and Need help is not, so the thread's categories (`ForumThreadCategory`) are what place it in a field;
  - the title placeholder changes to "What do you need help with?".
- **Feed row.** A thread in `need-help` renders its header as **"{name} is asking for help"**, with a **Help wanted** badge. Its reply action reads **Offer help** (renamed from "Help out" 2026-12-15, to match Spotlight). This is keyed off the forum slug, with no new field.
- **Help wanted pill.** A new What's New filter pill, **Help wanted**, between Forum and Peer Review. It is a pseudo-type, not a new `FeedItemType` source:
  - `?type=help` maps to `forum_thread` items flagged `isHelpRequest` (every `need-help` thread, plus posts in any other forum whose author ticked "I'm asking for help", added 2026-12-13), and in Phase 2 also to `help_request` items (§4.4);
  - Need help threads still appear under the **Forum** pill and in the unfiltered feed as usual;
  - in search mode the pill follows the existing rule: it shows only when it has matches.
- **Reaching helpers.** The Spotlight's "Members looking for help" card (§3.3) matches help requests (any thread flagged `isHelpRequest`, in a forum the member can open), via their categories against the member's interest areas, expertise and skills. That way a request reaches members in that field, not just whoever scrolls past.
- **"Only my communities": decided, always visible.** Need help threads show to every member, whatever their "only my communities" setting. Help requests are meant to reach as many potential helpers as possible. The forum has no field of its own (`categoryId: null`, like General), so the current feed and `isForumAccessibleToMember` logic already behave this way, and no filter change is needed. The thread's required category is used only for matching (the Spotlight's help card), never for hiding the thread. Verify during build that no community gate is accidentally applied through `ForumThreadCategory`.
- **Resolved state, deferred.** There's no "resolved" mark in Phase 1, so old requests look open. Once volume warrants it, add `ForumThread.resolvedAt DateTime?`. The author marks a thread resolved, the row reads "{name} got help", the badge goes away, and the Help wanted pill hides resolved threads by default.

### 3.5 Onboarding and launch cards

These are the only cards that repeat. At most one shows, at the top of the All feed (§3.2). They come back on a spaced schedule until the member completes the step, taps "Don't remind me", or the window ends:

| Card | Key | Showings | Window |
|---|---|---|---|
| Welcome / finish your profile | `onboarding:profile` | up to 3 (first showing, +3 days, +7 days) | until the profile is complete |
| Introduce yourself | `onboarding:intro` | up to 3, starting once the profile is complete | until they post, or 30 days after signup |
| Add your interests (grandfathered, none set) | `onboarding:interests` | up to 2, 14 days apart | until they add one |
| Need help / Can help launch | `launch:help-buttons` | up to 2, a week apart | 60 days from `SiteSettings.helpButtonsLaunchedAt` |

A new member sees welcome → intro before the launch card. Tapping a card's button without finishing the step counts as a showing; only the launch card stops on a tap (of Need help? or Can help?, on the card or in the + menu).

**State:** `EngagementCardState` holds one row per `(userId, cardKey)`: outcome `dismissed` (seen), `acted` or `opted_out`, plus `showCount` and `lastShownAt` for the schedule. It is written only for the signed-in member (`POST /api/me/engagement-cards`). The write is fire-and-forget; a failure means at worst one extra showing.

### 3.6 Measuring it

Umami events (`lib/analytics.ts`), never with ids or names: `spotlight-card-viewed` / `-card-clicked` / `-card-later` / `-card-opted-out` (card type, career stage, source: feed or tab), `spotlight-need-help`, `spotlight-can-help` (source: + menu or launch card), `spotlight-introduced` and `spotlight-followed` (card type, career stage).

Success indicators for the first 60 days:
- **Engaged rate**: the share of Spotlight tab visits and summary rows with at least one tap.
- **Click-through by card type**, to see which cards earn their place.
- **Onboarding completion** per card and per showing.
- Week-over-week change in meeting requests, review volunteer offers, forum replies to unanswered threads and new Need help threads.

## 4. Phase 2 — Knowledge Exchange

### 4.1 Concept

An **open help request**: a member describes what they need, *without addressing it to anyone in particular*. Members whose profile matches are told about it and can offer to help. The requester accepts one or more offers, and the conversation then moves onto the existing 1-1 rails (meeting request or inbox), which already handle scheduling, LiveKit and Knowledge Hours.

This is the general version of what Peer Review already does for content (`ReviewItem.seekingReviewers` + `ReviewVolunteerOffer` with `pending/accepted/declined/withdrawn`). It reuses that shape on purpose.

### 4.2 Data model (proposed)

```prisma
enum HelpRequestStatus {
  open
  closed
}

enum HelpOfferStatus {
  pending
  accepted
  declined
  withdrawn
}

model HelpRequest {
  id             String                    @id @default(cuid())
  requesterId    String
  requester      User                      @relation("HelpRequester", fields: [requesterId], references: [id])
  title          String
  description    String
  interestAreas  InterestArea[]            @default([])
  // optional skills via a HelpRequestSkill join, mirroring ProfileSkill
  format         ApplicationAvailability[] @default([])   // virtual / in-person / online review
  seekingOffers  Boolean                   @default(true)  // stop new offers without closing
  status         HelpRequestStatus         @default(open)
  lastActivityAt DateTime                  @default(now())  // feed sort, same convention as ReviewItem
  createdAt      DateTime                  @default(now())
  updatedAt      DateTime                  @updatedAt
  offers         HelpOffer[]

  @@index([requesterId])
  @@index([status, seekingOffers])
  @@map("help_requests")
}

model HelpOffer {
  id               String          @id @default(cuid())
  helpRequestId    String
  helpRequest      HelpRequest     @relation(fields: [helpRequestId], references: [id], onDelete: Cascade)
  helperId         String
  helper           User            @relation("HelpOffer", fields: [helperId], references: [id], onDelete: Cascade)
  note             String?
  status           HelpOfferStatus @default(pending)
  meetingRequestId String?         @unique   // set if acceptance opened a MeetingRequest
  createdAt        DateTime        @default(now())
  respondedAt      DateTime?

  @@unique([helpRequestId, helperId])
  @@index([helperId])
  @@map("help_offers")
}
```

### 4.3 Flow

1. **Post.** Need help? → `/exchange/new`. The form asks for title, description, interest areas (required, at least 1), optional skills, and format. The usual RHF + Zod form, and the same "no identifiable patient or client details" confirmation that Peer Review uses.
2. **Match and notify.** On creation, find Directory-eligible members who overlap on `interestAreas` (and skills, if given), ranked by: has `openTo: mentoring` > career stage `expert` > overlap count. Notify at most **10** (`help_request_match`). They are rate-limited per helper, at most 3 match notifications a week, so experts don't get flooded. Everyone else can still find the request.
3. **Offer.** A helper opens the request and clicks "Offer to help", with an optional note. The requester is notified (`help_offer_received`).
4. **Accept or decline.** The requester accepts one or more offers. Acceptance (`help_offer_accepted`, to the helper) opens one of:
   - a **meeting request** from the requester to the helper, pre-filled with the request's title as the topic. This puts it on the existing `MeetingRequest` lifecycle, so Knowledge Hours accrue through the existing `meeting_request` contribution source and rules, and attendance auto-credit applies; or
   - an **inbox thread**, if the format is `online_review` or the requester picks "just message".
5. **Close.** The requester closes the request at any point, or it auto-closes after 30 days without activity. Pending offers move to `declined`, without a notification.

### 4.4 Surfaces

- **`/exchange`** has two tabs:
  - **Need help:** my requests and their offers.
  - **Can help:** open requests matching my profile first, then all open requests, filterable by interest area.
- **Spotlight:** the Need help? / Can help? buttons (+ menu and launch card) now go to `/exchange/new` and `/exchange?tab=can-help`. Open help requests join the "Members looking for help" card. Offers on your own request are notifications only, never a Spotlight card.
- **What's New feed:** a new `help_request` item type, sorted by `lastActivityAt` and shown under the existing **Help wanted** pill (§3.4.1) alongside Need help threads, with the same "{name} is asking for help" row style. It respects "only my communities" through each interest area's community mapping.
- **Notifications (§4.10):** `help_request_match`, `help_offer_received`, `help_offer_accepted`, each with a preference toggle in `/settings`.
- **Directory / profile:** a "Helped N members" count on profiles, from accepted offers.
- **Community post:** the request form offers "Also post to the community". When it's ticked, a linked help-request thread is created in General (like a Library item's discussion thread), and it serves as the request's public discussion. The forum and Knowledge Exchange are then one system, not two.
- **MCP server:** read and offer tools (`exchange_list_open`, `exchange_offer_help`) can follow later, using the existing two-step confirm pattern.

### 4.5 Explicitly not in Phase 2

- Knowledge Hours for an offer by itself. Credit only comes once the interaction happens through a meeting or a confirmed self-report, never for clicking "Offer".
- Public, signed-out visibility of help requests. They are members-only, like the browse pages.
- Restricted, invite-only requests. Use a direct meeting request for that.

## 5. Delivery plan

**Phase 1** (built 2026-12-10, reworked 2026-12-12):
1. `EngagementCardState` and the Need help forum, `/post/new?forum=`, the "is asking for help" feed row and the Help wanted pill (§3.4.1).
2. Need help / Can help destinations, the + menu entries, and `?openTo=` / `?interest=` support on `/members`.
3. Onboarding and launch cards with their schedules, "Don't remind me" and `SiteSettings.helpButtonsLaunchedAt`.
4. The Spotlight deck: discovery-card queries, the mid-scroll trigger, daily pacing with backoff, the swipeable deck, and Umami events. (Since 2026-12-14 the deck is retired in favour of the Spotlight tab and inline cards, §3.1–3.2.) (This replaced the first build's Your Nasiha tile and list.)

**Phase 2:**
1. `HelpRequest` / `HelpOffer` models and migration, plus the create form and `/exchange`.
2. Matching, notifications and rate limiting.
3. Acceptance → meeting request or inbox handoff.
4. Feed item type, help requests in the Spotlight help card, button retarget, and the `launch:knowledge-exchange` card.
5. Settings toggles, profile count, and Meilisearch indexing of open requests.

## 6. Open questions

1. ~~**Name.**~~ Resolved 2026-12-12: moot, the Your Nasiha tile and list were removed; the deck is the **Spotlight**.
2. ~~**Frequency limits.**~~ Resolved 2026-12-12: mid-scroll, at most once per local day, backing off to 2 then 4 days (§3.1). Check the engaged rate (§3.6) after the first month.
3. **Spotlight beyond What's New.** Should the Spotlight (now a tab, formerly the deck) also appear on other member pages (Library, Forums, Directory)? Recommended: no, until What's New shows it is welcome.
4. **Peer Review vs. Knowledge Exchange overlap.** Should "Request a peer review" become one *kind* of help request, or stay a separate feature? Recommended: keep them separate. Peer review is attached to a piece of content and can be published to the Library, which a help request isn't. Cross-link the two from the Need help? choices.
5. **Match notification cap.** Are 10 per request and 3 per helper per week right? Recommended: start this strict, because experts are the scarce resource, and loosen it if requests go unanswered.
6. **Friend tier.** Friend-tier members are excluded from the Directory (§4.5). Can they *post* help requests, offer help, both, or neither? Recommended: neither, for consistency with the Directory.
7. **Help requests and communities.** Should a request carry explicit communities, as Library items do, or derive them from its interest areas? Recommended: derive them, to keep the form short.

## 7. PRD.md changes (applied 2026-12-10, revised 2026-12-12 for the Spotlight)

- **§4.3:** the welcome card, and that the profile banner suppresses the people cards.
- **New §4.19, "Spotlight":** Phase 1 behavior from §3 above.
- **New §4.20, "Knowledge Exchange":** Phase 2, from §4 above.
- **§4.13 Forums:** the Need help forum, the required category, the "is asking for help" row and the Help wanted pill (§3.4.1).
- **§4.17 Circles:** note that a "New circle for you" card would depend on circles being built.
- **§4.10:** the three new notification types, and a note that the Spotlight never repeats a notification.
- **§5 IA:** add `/exchange`, `/exchange/new`, `/exchange/[id]`. Note that `/whats-new` carries the Spotlight tab, summary row and onboarding card.
- **§7:** `EngagementCardState`, `HelpRequest`, `HelpOffer`.
- **§11:** add the open questions from §6.
- **§12:** acceptance criteria for the Spotlight deck (trigger, daily pacing and backoff, cards and their order, controls), never repeating the bell, visibility, onboarding schedules, Need help / Can help, and the help-request lifecycle.

## 8. Rejected alternative: make `/dashboard` the landing page

The earlier proposal was to redirect sign-in to a redesigned `/dashboard` and rename What's New to "Discussions". It was rejected for three reasons:
- It moves members away from the feed they already know, and the feed is where curated articles, circles and announcements already appear.
- "Discussions" would collide with **Forums**, which is where discussions already happen. Members would face two near-identical destinations.
- The Spotlight approach gets the same engagement result. It reuses the dashboard's data without the redirect, the rename or rewriting the §4.3 first-sign-in copy.
