# Community Engagement Revamp — Spotlight + Knowledge Exchange

**Status:** Accepted into `PRD.md` §4.19 (Phase 1) and §4.20 (Phase 2), 2026-12-10. Open decisions tracked in PRD §11.27. Phase 1 built 2026-12-10 as "Your Nasiha" tiles, then reworked into the Spotlight deck 2026-12-12 (§3); build decisions in `docs/community-engagement-phase1-decisions.md`
**Date:** 2026-12-09
**Supersedes:** the earlier chat notes in this file, and this spec's earlier drafts (an always-visible panel above the feed, then a corner tile). The notes also floated making `/dashboard` the landing page and renaming What's New to "Discussions"; that idea was rejected (see §8).

---

## 1. Summary

What's New (`/whats-new`) stays the page members land on after signing in. Partway through a member's scroll, at most once a day, What's New floats in a **Spotlight**: a small deck of cards about people and questions in their field (members looking for help, unanswered questions, members who share their interests or expertise, new members). The member swipes or clicks through it, or closes it. It never repeats what the bell already says. The two headline actions, **Need help** and **Can help**, live in the existing **+** (compose) menu.

The work comes in two phases:

1. **Phase 1, the Spotlight.** Built mostly from data and queries that already exist (`components/dashboard/*`, notifications, Directory). No new feature domain.
2. **Phase 2, Knowledge Exchange.** A new open-request flow: a member posts a need, matching members offer to help, the requester accepts an offer, and the two continue in a meeting request or inbox thread that already earns Knowledge Hours. Modeled on the Peer Review volunteer flow (`ReviewItem` + `ReviewVolunteerOffer`).

## 2. Goals and non-goals

**Goals**
- Shift members from reading the feed toward exchanging knowledge, without taking away the feed they know.
- Put people and questions in front of members that they would not otherwise find, at most once a day and never repeating the bell.
- Make asking for help and offering help easy to find from anywhere on the feed.

**Non-goals**
- Changing the post-sign-in redirect. It stays `/whats-new` (`NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL`, `accept-invite` `forceRedirectUrl`).
- Renaming What's New, or removing or reworking `/dashboard`. The dashboard stays as the full view.
- Real-time pop-ups. Spotlight cards are chosen when the page loads; there is no live push (no realtime infrastructure, PRD §8).
- ML-based recommendations. Phase 1 matching is rule-based.
- Changes to the "This week" events strip. It stays exactly as it is today.

## 3. Phase 1 — Spotlight

*Revised 2026-12-12.* The first build (2026-12-10) floated a "Your Nasiha" tile for events that concerned the member: hours to confirm, meeting requests, review volunteers, an event starting soon, with a list of every card behind a filter-row button. Every one of those events already raises a bell notification or shows in the This week strip, so the tile mostly repeated them. The tile, the list and the button were removed, and the Spotlight below replaced them. The earlier design is in this file's git history.

### 3.1 When the deck appears

- `/whats-new` only, in the plain browse view (no search, no type pill).
- **Mid-scroll**: once the 8th feed row has scrolled above the top of the screen, or after 30 seconds on the feed with the tab visible, whichever comes first. Members who bounce off the feed never see it.
- **Holds for a live event** (2026-12-12): while any event or meeting in the member's reminders is live (the host started it, or its scheduled start has passed and it hasn't ended), the automatic deck waits, so it never covers the Join now notice; it rechecks on every scroll and every second and can still float in once the event ends. "Starting soon" doesn't hold it. The ✨ button still opens it on demand.
- **At most once per local calendar day**, on any device: the server stamps `User.spotlightShownAt` when a deck appears. At most one per visit (a `sessionStorage` flag).
- **Backoff:** a deck closed without any tap increments `User.spotlightIgnoredStreak`; a tap resets it. At 3 the gap becomes 2 days, at 6 it becomes 4.
- **No cards, no deck.** A card with nothing to list is never built.
- **On demand** (added 2026-12-12): a ✨ icon button at the end of the filter row (where the Your Nasiha button used to be) opens the deck whenever the member likes, and clicking it again closes whichever deck is open (`aria-expanded`; close method `button`). It is shown on any type filter but not in search results, and only when there's a card. It pulses gently (`motion-safe` only) while the automatic deck still holds a card not viewed this visit. The on-demand deck includes already-seen discovery cards (`selectDeck(..., { includeSeen: true })`); onboarding cards still follow their schedule. Opening it never posts to `/api/me/spotlight`, so it never stamps the day or touches the streak. Cards viewed this way are dropped from a later automatic deck in the same visit.

### 3.2 Look and controls

- A **bottom sheet** (2026-12-12): slides up from the bottom edge, exactly as wide as the What's New feed column and lined up with it (it measures the feed's content box, `data-spotlight-frame`, and follows window resizes), so it is full width on phones and never wider than the feed on desktop, and looks exactly like the live-events sheet: frosted card (`bg-card/60` over `backdrop-blur-xl`, `bg-card/90` where blur isn't supported), `rounded-t-2xl` with a border, a soft upward shadow and the same grab handle. The page behind is dimmed like the app's other dialogs (`bg-black/40`, no blur); a tap on it closes the sheet. The sheet never moves under the finger: a swipe is judged when the finger lifts (sideways changes card, down closes), like the live-events sheet. It stays compact: one header row (card icon, progress, ×), a smaller avatar, and the body is capped at 60% of the screen height and scrolls past that. Every card type uses the brand blue for its icon and message bubbles; only the icon differs. Springs in from below; under reduced motion it fades only.
- **Desktop: a corner popup** (2026-12-12). Where the event reminder is a corner card rather than a drawer (`useIsPhone` false: tablets and desktop), the Spotlight is a 28rem card (widened from 24rem on 2026-12-13) in the bottom-right corner with the same frosted look, rounded corners and shadow as that reminder, and no grab handle. It is non-modal: no dimming, the page stays usable (scrolling, clicking and typing never close it, and an automatic popup doesn't take focus); ×, Esc, "Later"/"Not now" or Done close it. When the event reminder card is showing, it stacks just above it. Phones keep the bottom sheet.
- One card at a time. Header (decluttered 2026-12-12): the card-type icon and label (e.g. "Shared interests", renamed from "Your people" on 2026-12-13 so it isn't confused with the My people follow list) with × on one row, and a segmented progress bar under it. There is no footer bar.
- **Conversational (1.12, 2026-12-12).** The card's message is plain text (a bold line, then a grey one), all shown at once when the sheet opens. The typing dots, the line-by-line fade-in, and the speech bubbles and boxed panels were removed on request (2026-12-12). Item rows are plain, separated by thin lines. Thread cards list up to 3 threads (title and a one-line reason). Actions are reply chips: the card's action or "See all" (acted, navigates), "Need help?" / "Can help?" on the launch card, "Later" / "Not now" (next card), "Don't remind me" (opted out).
- **People carousel** (2026-12-12). People and new-member cards show up to 5 members, those with the most interest areas and tagged skills in common first (ties: mentoring match then weekly rotation on people cards, newest on new-member cards; members already in touch always after the rest), in a horizontal carousel that snaps each member to the centre (its neighbours peek in either side; dots below show where you are, and clicking or tapping one jumps to that member; on mouse/trackpad devices ‹ › "Previous member" / "Next member" arrows sit either side of the dots). Each member shows an 80px avatar (initials when there is no photo) and their name in the link colour, both opening `/members/{id}` (counts as acting on the card and closes the Spotlight), location (`Profile.city`, `countryRegion`), a row of small badges for everything they are open to (`Profile.openTo`, profile wording: Mentoring others, Being mentored, Study partner, Collaboration, Just chatting; since 2026-12-13, was a single mentoring note) with the viewer's match filled and first (Mentoring others for non-experts, Being mentored for experts), the rest outlined, then the interests (filled) and expertise (outlined) they share, all in one wrapping row of pills (merged 2026-12-13), and their own actions: Send a hello (or See last message) and the private Follow button (`FollowMemberButton`, "My people", no notification), which updates in place, counts as acting on the card (`spotlight-followed`) and leaves the deck open. The card itself gets a single "Not now" under the carousel. Swiping inside the carousel scrolls it and never changes card; swipes elsewhere and the arrow keys move between cards (`deckStep`).
- **Send a hello** (the chip was "Introduce yourself" until 2026-12-12). One tap posts to `POST /api/me/spotlight/introduce` with the member's id; the server sends, as the signed-in member, the Inbox message "Hi {first name}, I'm {name} and we share an interest in {up to 3 shared}. Nice to see you in the community!" (subject "Hello from a fellow NASIHA member") with the usual notification and email. It refuses (404) anyone the card couldn't offer: not listed, not Directory tier, suspended, nothing shared, or the sender; refuses (409) a member already in an Inbox conversation with them, either way; and allows 10 an hour (429). Members already in touch stay on people cards, after the ones the viewer hasn't talked to, with a "See last message" chip (was "Open conversation" until 2026-12-12) linking to their latest thread (`/inbox?item={root id}`) instead of Send a hello. The deck stays open: the chip turns into "Sent!", or shows the error and offers the chip again.
- Swipe left or right on touch screens, the arrow keys, or the reply chips ("Later", "Not now") move between cards. Those moving-on chips only show when another card follows; on the last card × closes the deck (2026-12-13). Swipe down, ×, a tap outside the sheet or Esc closes it.
- Built on the Radix dialog (focus trap, focus returns on close). It carries `data-no-swipe`, so it never moves the What's New panes, and mouse drags never move cards.

### 3.3 The cards

Up to 4 cards per deck, in this order:

1. **One onboarding or launch card**, if one is due (§3.5).
2. **Members looking for help** — help requests (§3.4.1) and open peer-review calls (`seekingReviewers`) from the last 14 days whose categories match the member's interest areas, expertise or skills. A review call also matches on the expertise it asks for (`ReviewItemSkill`, added 2026-12-13), and that skill is the one the card names. Never their own, ones they already replied to or volunteered for, or ones they were invited to review. Key `help:{newest id}`.
3. **Unanswered questions** — forum threads from the last 14 days in the member's field, open to the whole community, that nobody but the author has posted in. Never event, Library or article discussion threads, never invite-only or group-message threads, and never a forum the member can't open. Key `unanswered:{newest id}`.
4. **Members who share your interests or expertise** — Directory members sharing an interest area or skill, scored by overlap. Students and early-career members see members open to mentoring first; experts see members open to being mentored first. Ties rotate weekly. Key `people:{ISO week}`; "See all" opens `/members?interest=…`.
5. **New members in your field** — joined in the last 14 days and sharing an interest or skill. Key `new-members:{newest id}`. They are left off card 4, so nobody appears twice.

People cards (4, 5) only ever name Directory-listed, unsuspended members of a Directory tier; they need the viewer to be of a Directory tier too, and wait until the §4.3 profile banner is gone. A card is recorded as **seen** the first time it is viewed and never comes back; because its key carries the newest item's id (or the week), new content makes a new card.

**Never in the Spotlight:** anything the bell or the This week strip already shows — meeting requests, hours to confirm, review volunteers, events starting soon, unread messages.

### 3.3a The Spotlight tab (2026-12-14, objective 1.13)

The deck's discovery cards also live in a pane of their own, so members can browse them whenever they like instead of waiting for the deck:

- What's New's toggle is **All | Following | Spotlight** for every member outside search; members who follow nobody get **All | Spotlight**.
- The pane is a stack of **rails**, one sideways-scrolling row per card kind with something to show: Can you help?, No replies yet, Shared interests, New here. Each holds up to 12 items or members (`RAIL_MAX_ITEMS`), built by the deck's own queries (`discoveryCards` in `lib/spotlight-server.ts`), so matching and visibility are identical.
- Rows snap to each card; on phones each card is about 85% of the width so the next one peeks in; mouse and trackpad screens get ‹ › arrows; each row ends with a See all card. Rails carry `data-no-swipe`, so swiping a rail never switches panes.
- Cards keep their actions: Offer help / Volunteer to review / Reply (open the thread or review), Send a hello (Welcome them on New here) or See last message, and Follow, in place.
- `/whats-new?view=spotlight` opens the pane; `#help`, `#unanswered`, `#people`, `#new-members` scroll to a rail. Switching panes keeps `?view=` in the address bar.
- Loaded from `GET /api/me/spotlight` on first opening the pane. Read-only: it never paces the deck. Opening the pane records its cards as seen and tracks `card-viewed` with `source: tab`. Empty: "Add more interests". Failed: "Try again", inside the pane only.
- **New-items dot (1.15):** the Spotlight pill gets an orange dot (screen readers hear "Spotlight, new items") while the member's rails hold anything they haven't had on screen. When the pane loads, it posts the items it shows to `POST /api/me/spotlight/visit`, stored per member in `SpotlightSeenItem` (kind + item id, `seenAt` refreshed each visit, rows unseen for 90 days pruned); that clears the dot on every device. `getSpotlightNewCounts` (counts per kind, from the member's own rails, so visibility rules hold) backs `GET /api/me/spotlight/new`, which the pill fetches after the feed renders; a failure just means no dot. Members already in an Inbox conversation never count as new.
- **Summary row in the All feed (1.16):** `SpotlightSummaryRow` sits once after the 5th All feed item (`summaryRowIndex`, via `FeedList`'s `insertAfter`), only on the plain browse view (`summaryRowAllowed`: no search, no type filter). It shows "Spotlight for you", up to three faces, the top new item in words (`summaryContent`: help request, then unanswered question, then new member, then shared interests), a chip per kind (`summaryChips`), Open Spotlight and ×. `GET /api/me/spotlight/new` now returns `getSpotlightSummary`, which feeds both the dot and the row from one fetch (shared through `SpotlightSummaryContext`). Chips set the rail hash and switch to the pane, which scrolls to the rail (`railRequest`). Dismiss posts `opted_out` for `summaryKey(counts, newItems)`, so it holds on every device until the counts or the new items change. Umami: `spotlight-summary-shown` / `-opened` / `-chip` (cardType = rail kind) / `-dismissed`; all Spotlight events are listed on `/admin/community-engagement` (`SPOTLIGHT_EVENTS`).
- Next (separate objective): retire the automatic deck and ✨ button (1.14).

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
- **Feed row.** A thread in `need-help` renders its header as **"{name} is asking for help"**, with a **Help wanted** badge. Its reply action reads **Help out**. This is keyed off the forum slug, with no new field.
- **Help wanted pill.** A new What's New filter pill, **Help wanted**, between Forum and Peer Review. It is a pseudo-type, not a new `FeedItemType` source:
  - `?type=help` maps to `forum_thread` items flagged `isHelpRequest` (every `need-help` thread, plus posts in any other forum whose author ticked "I'm asking for help", added 2026-12-13), and in Phase 2 also to `help_request` items (§4.4);
  - Need help threads still appear under the **Forum** pill and in the unfiltered feed as usual;
  - in search mode the pill follows the existing rule: it shows only when it has matches.
- **Reaching helpers.** The Spotlight's "Members looking for help" card (§3.3) matches help requests (any thread flagged `isHelpRequest`, in a forum the member can open), via their categories against the member's interest areas, expertise and skills. That way a request reaches members in that field, not just whoever scrolls past.
- **"Only my communities": decided, always visible.** Need help threads show to every member, whatever their "only my communities" setting. Help requests are meant to reach as many potential helpers as possible. The forum has no field of its own (`categoryId: null`, like General), so the current feed and `isForumAccessibleToMember` logic already behave this way, and no filter change is needed. The thread's required category is used only for matching (the Spotlight's help card), never for hiding the thread. Verify during build that no community gate is accidentally applied through `ForumThreadCategory`.
- **Resolved state, deferred.** There's no "resolved" mark in Phase 1, so old requests look open. Once volume warrants it, add `ForumThread.resolvedAt DateTime?`. The author marks a thread resolved, the row reads "{name} got help", the badge goes away, and the Help wanted pill hides resolved threads by default.

### 3.5 Onboarding and launch cards

These are the only cards that repeat. At most one is in a deck, at the front. They come back on a spaced schedule until the member completes the step, taps "Don't remind me", or the window ends:

| Card | Key | Showings | Window |
|---|---|---|---|
| Welcome / finish your profile | `onboarding:profile` | up to 3 (first deck, +3 days, +7 days) | until the profile is complete |
| Introduce yourself | `onboarding:intro` | up to 3, starting once the profile is complete | until they post, or 30 days after signup |
| Add your interests (grandfathered, none set) | `onboarding:interests` | up to 2, 14 days apart | until they add one |
| Need help / Can help launch | `launch:help-buttons` | up to 2, a week apart | 60 days from `SiteSettings.helpButtonsLaunchedAt` |

A new member sees welcome → intro before the launch card. Tapping a card's button without finishing the step counts as a showing; only the launch card stops on a tap (of Need help? or Can help?, on the card or in the + menu).

**State:** `EngagementCardState` holds one row per `(userId, cardKey)`: outcome `dismissed` (seen), `acted` or `opted_out`, plus `showCount` and `lastShownAt` for the schedule. It is written only for the signed-in member (`POST /api/me/engagement-cards`). Deck pacing (`POST /api/me/spotlight`) writes only `spotlightShownAt` and `spotlightIgnoredStreak` on their own `User` row. Both writes are fire-and-forget; a failure means at worst one extra showing.

### 3.6 Measuring it

Umami events (`lib/analytics.ts`), never with ids or names: `spotlight-deck-shown` (trigger: scroll, dwell or manual, card count), `spotlight-deck-closed` (method, engaged, cards viewed; trigger: manual for the ✨ button), `spotlight-card-viewed` / `-card-clicked` / `-card-opted-out` (card type, career stage), `spotlight-need-help`, `spotlight-can-help` (source: + menu or launch card), `spotlight-introduced` and `spotlight-followed` (card type, career stage).

Success indicators for the first 60 days:
- **Engaged rate**: the share of decks with at least one tap. Below about 15–20%, the cards aren't earning the interruption; cut a card type before loosening anything.
- **Click-through by card type**, to see which cards earn their place.
- **Backoff share**: how many members sit on the 2- or 4-day gap.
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
4. The Spotlight deck: discovery-card queries, the mid-scroll trigger, daily pacing with backoff, the swipeable deck, and Umami events. (This replaced the first build's Your Nasiha tile and list.)

**Phase 2:**
1. `HelpRequest` / `HelpOffer` models and migration, plus the create form and `/exchange`.
2. Matching, notifications and rate limiting.
3. Acceptance → meeting request or inbox handoff.
4. Feed item type, help requests in the Spotlight help card, button retarget, and the `launch:knowledge-exchange` card.
5. Settings toggles, profile count, and Meilisearch indexing of open requests.

## 6. Open questions

1. ~~**Name.**~~ Resolved 2026-12-12: moot, the Your Nasiha tile and list were removed; the deck is the **Spotlight**.
2. ~~**Frequency limits.**~~ Resolved 2026-12-12: mid-scroll, at most once per local day, backing off to 2 then 4 days (§3.1). Check the engaged rate (§3.6) after the first month.
3. **Spotlight beyond What's New.** Should the deck also appear on other member pages (Library, Forums, Directory)? Recommended: no, until What's New shows it is welcome.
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
- **§5 IA:** add `/exchange`, `/exchange/new`, `/exchange/[id]`. Note that `/whats-new` carries the Spotlight deck.
- **§7:** `EngagementCardState`, `HelpRequest`, `HelpOffer`.
- **§11:** add the open questions from §6.
- **§12:** acceptance criteria for the Spotlight deck (trigger, daily pacing and backoff, cards and their order, controls), never repeating the bell, visibility, onboarding schedules, Need help / Can help, and the help-request lifecycle.

## 8. Rejected alternative: make `/dashboard` the landing page

The earlier proposal was to redirect sign-in to a redesigned `/dashboard` and rename What's New to "Discussions". It was rejected for three reasons:
- It moves members away from the feed they already know, and the feed is where curated articles, circles and announcements already appear.
- "Discussions" would collide with **Forums**, which is where discussions already happen. Members would face two near-identical destinations.
- The Spotlight approach gets the same engagement result. It reuses the dashboard's data without the redirect, the rename or rewriting the §4.3 first-sign-in copy.
