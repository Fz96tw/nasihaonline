# Community Engagement Revamp — "Your Nasiha" tiles + Knowledge Exchange

**Status:** Accepted into `PRD.md` §4.19 (Phase 1) and §4.20 (Phase 2), 2026-12-10. Open decisions tracked in PRD §11.27. Phase 1 built 2026-12-10 (except the circle card); build decisions in `docs/community-engagement-phase1-decisions.md`
**Date:** 2026-12-09
**Supersedes:** the earlier chat notes in this file, and this spec's earlier drafts (an always-visible panel above the feed, then a corner tile). The notes also floated making `/dashboard` the landing page and renaming What's New to "Discussions"; that idea was rejected (see §8).

---

## 1. Summary

What's New (`/whats-new`) stays the page members land on after signing in. When something happens that concerns a member, What's New **floats a single "Your Nasiha" tile into the center of the screen**. That covers things like a meeting request, hours to confirm, a review request in their field, or their event starting soon. The tile has one call to action, and the member can tap it, or click or swipe it away. These events are rare, so when one does happen it is worth interrupting the member for. Everything else that currently applies is one click away in a **"Your Nasiha" list**, opened from a button in the filter row. The two headline actions, **Need help** and **Can help**, live in that list and in the existing **+** (compose) menu.

The work comes in two phases:

1. **Phase 1, the tiles.** Built mostly from data and queries that already exist (`components/dashboard/*`, notifications, Directory). No new feature domain.
2. **Phase 2, Knowledge Exchange.** A new open-request flow: a member posts a need, matching members offer to help, the requester accepts an offer, and the two continue in a meeting request or inbox thread that already earns Knowledge Hours. Modeled on the Peer Review volunteer flow (`ReviewItem` + `ReviewVolunteerOffer`).

## 2. Goals and non-goals

**Goals**
- Shift members from reading the feed toward exchanging knowledge, without taking away the feed they know.
- Interrupt a member only when something has actually happened that concerns *them*. Standing suggestions never interrupt.
- Make asking for help and offering help easy to find from anywhere on the feed.

**Non-goals**
- Changing the post-sign-in redirect. It stays `/whats-new` (`NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL`, `accept-invite` `forceRedirectUrl`).
- Renaming What's New, or removing or reworking `/dashboard`. The dashboard stays as the full view; the Your Nasiha list links to it.
- Real-time pop-ups. Tiles are chosen when the page loads; there is no live push (no realtime infrastructure, PRD §8).
- ML-based recommendations. Phase 1 matching is rule-based.
- Changes to the "This week" events strip. It stays exactly as it is today.

## 3. Phase 1 — "Your Nasiha" tiles

### 3.1 Where and when a tile appears

- **Page:** `/whats-new` only, on the plain browse view (no `q`, no `type` filter), in either pane. Not on other pages in Phase 1.
- **Position:** centered horizontally and vertically in the viewport, over a light scrim (about `bg-black/20`). On desktop it is about 400px wide; on mobile, the screen width minus side margins.
- **Entrance:** it floats in, fading in while scaling up from about 95% and rising a few pixels, over roughly 250ms. It appears about **1 second after the page loads**, so the feed is visible first and the tile doesn't arrive mid-paint.
- **Which events pop up:** only cards marked **pop-up** in §3.3. These are things that happened since the member last saw them. The three onboarding tiles (§3.3) also pop up, on their own spaced schedule. The one standing suggestion, "People to meet", appears only in the Your Nasiha list (§3.4).
- **Frequency limits:**
  - **one tile per visit**, tracked in `sessionStorage`. Once it has been shown, it doesn't appear again until the next visit, even if the member returns to the feed;
  - **a daily safety cap of 3**, counted in a cookie `your_nasiha_shown=<YYYY-MM-DD>:<n>` by the member's local date. This guards against a sudden burst of events, for example right after a big review call goes out.
- **Several pending events:** the tile shows the highest-priority one, with a footer line **"+N more in Your Nasiha"** that opens the list. The rest wait for the list, or for the next visit.
- **Selection:** the server picks the highest-priority pop-up card that hasn't already been shown and dismissed or acted on (§3.5). If none qualifies, nothing appears.
- **Loading:** the card is computed server-side inside its own `<Suspense>`, so a slow card query never delays the feed. The client component handles the delay, the limits and the animation.
- **Accessibility:** this is an interruption, so it behaves as a dialog:
  - `role="dialog"` with `aria-modal="true"`, labelled by the tile's title;
  - focus moves to the primary button, and goes back to where it was when the tile closes;
  - Esc closes the tile;
  - under `prefers-reduced-motion`, it fades in and out with no scale or slide.

  The shadcn `Dialog` primitive already does all of this, so it should be the base.

### 3.2 Tile layout and dismissal

```
            ░░░░░░░░░░░░░░░ feed, lightly dimmed ░░░░░░░░░░░░░░░
            ░░░░  ┌──────────────────────────────────┐  ░░░░░░░
            ░░░░  │ ● Your Nasiha                 ×  │  ░░░░░░░
            ░░░░  │                                    │  ░░░░░░░
            ░░░░  │  Dr. A. asked to meet with you     │  ░░░░░░░
            ░░░░  │  "Study design for my thesis"      │  ░░░░░░░
            ░░░░  │  Proposed: Thu 7pm, Fri 6pm        │  ░░░░░░░
            ░░░░  │                                    │  ░░░░░░░
            ░░░░  │  [ Respond → ]                     │  ░░░░░░░
            ░░░░  │  +2 more in Your Nasiha            │  ░░░░░░░
            ░░░░  └──────────────────────────────────┘  ░░░░░░░
            ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
```

- **Header:** a small "Your Nasiha" label and ×.
- **Body:** a title and at most three lines of detail.
- **Actions:** one primary button that goes to the feature. Below it, when there are more, the "+N more in Your Nasiha" link.
- **Onboarding tiles only:** a small **"Don't remind me"** link under the primary button (§3.3, onboarding tiles).
- **Ways to dismiss**, all equivalent:
  - the × button;
  - a click or tap on the scrim, outside the tile;
  - Esc;
  - **a swipe in any direction** on touch screens. The tile follows the finger and flies off once it passes about 30% of its width or height, or on a fast flick. A shorter drag springs back.
- The tile carries `data-no-swipe`, so a swipe on it never starts a What's New pane swipe. Any hover effects are gated behind `[@media(hover:hover)]`, because ungated hover zoom on chips previously stalled swipes in mobile Safari and Firefox.
- **Exit animation:** it fades out and floats off in the swipe direction, or scales down slightly for click, ×, scrim or Esc.

### 3.3 Card catalog (rule-based)

Every card has a stable `cardKey`, used for dismiss and acted-on tracking (§3.5). The tile shows the eligible pop-up card with the lowest priority number, with ties broken by recency. The Your Nasiha list (§3.4) shows **all** eligible cards in the same order.

| Priority | Card | Eligible when | Pop-up? | Source (existing) | `cardKey` |
|---|---|---|---|---|---|
| 1 | **Waiting on you**: Knowledge Hours to confirm | the member has pending ledger entries where they are the counterpart | yes | `PendingConfirmationsWidget` query | `pending-confirmations:{newestEntryId}` |
| 1 | **Waiting on you**: meeting request to answer | a received `MeetingRequest` is `pending` | yes | inbox / meeting-request queries | `meeting-request:{id}` |
| 1 | **Waiting on you**: review volunteers to answer | own `ReviewItem` has `pending` `ReviewVolunteerOffer`s | yes | review queries | `review-offers:{reviewItemId}:{newestOfferId}` |
| 2 | **Your next event** | member has an RSVP'd or hosted event starting in the next 24h | yes | schedule widget query | `next-event:{eventId}` |
| 3 | **Someone could use your help** | a Need help forum thread (§3.4.1), or an open `ReviewItem` with `seekingReviewers`, created or re-opened since the member's last visit, shares a category or interest area with the member's `interestAreas`/`expertiseAreas`, and the member isn't the submitter and hasn't already offered | yes | review queries | `review-call:{reviewItemId}` |
| 4 | **New circle for you** *(blocked: circles aren't built yet)* | an active circle, activated since the member's last visit, in a community they follow and not yet joined | yes | circles queries (none exist yet) | `circle:{threadId}` |
| 4 | **People to meet** | Directory-eligible members who share ≥1 `interestArea`, chosen by career stage (see below) | no, list only | Directory search | `people:{interestArea}:{isoWeek}` |
| 6 | **Welcome: finish your profile** | new member (`requiresProfileOnboarding`) whose profile is still incomplete | yes, onboarding schedule | §4.3 banner's missing-fields check | `onboarding:profile` |
| 6 | **Introduce yourself** | account under 30 days old, profile complete, and the member has never posted a forum thread or reply (posts from `/post/new` count) | yes, onboarding schedule | forum queries | `onboarding:intro` |
| 6 | **Add your interests** | member *not* on `requiresProfileOnboarding` (grandfathered) whose `interestAreas` is empty | yes, onboarding schedule (2 showings) | profile | `onboarding:interests` |
| 7 | **New: Need help / Can help** (launch) | every eligible member, within 60 days of the Phase 1 launch | yes, onboarding schedule (2 showings) | launch date in `SiteSettings` | `launch:help-buttons` |

**Circles dependency.** PRD §4.17 specifies circles, but nothing exists in code yet: no `isCircle`/`circleStatus` fields on `ForumThread`, no `/circles` routes, no queries. The "New circle for you" card ships only once circles do, and Phase 1 doesn't depend on it.

**"Since the member's last visit"** is measured against a new `User.lastWhatsNewVisitAt`, bumped on each visit and throttled to one write per 30 minutes. Without it, "new" review calls and circles would keep popping up as the same items.

**The tile overlaps with notifications on purpose.** "Waiting on you" items also raise a bell notification (§4.10). The tile is the version the member can act on right away, and the one they can't miss on landing. Because a `cardKey` includes the newest item's id, each new item can pop up once and no more.

**Onboarding tiles repeat; event tiles don't.** A member is likely to dismiss an onboarding tile the first time they see it, so for these three, dismissing means *later*, not *never*:

| Tile | Showings | Spacing | Stops when |
|---|---|---|---|
| Welcome: finish your profile | up to 3 | first visit, then ≥3 days later, then ≥7 days after that | the profile is complete |
| Introduce yourself | up to 3 | first visit after the profile is complete, then ≥3 days, then ≥7 days | they post, or the account turns 30 days old |
| Add your interests | up to 2 | any visit, then ≥14 days later | they add at least one interest area |
| New: Need help / Can help | up to 2 | any visit, then ≥7 days later | they click either button, or 60 days have passed since launch |

All four also stop for good on **"Don't remind me"**, or when the primary button is clicked and the condition becomes true. Clicking the button without finishing, for example opening `/post/new` and leaving, counts as one showing, not as done. Onboarding and launch tiles have the lowest priority, so a real event always pops up first and the onboarding tile waits for a later visit.

**Onboarding copy and actions:**
- **Welcome:** "Welcome to NASIHA. Add your interests and expertise so members can find you, and so we can suggest mentors and people in your field." → **Finish my profile** (`/profile`). This is the *why*; the §4.3 banner keeps listing the missing fields on every page in between.
- **Introduce yourself:** "We welcomed you on the feed. Say hello and tell members what you work on and what you'd like to learn." → **Write an intro** (`/post/new`, pre-filled with a starter: "Hi, I'm… I work in… I'm hoping to learn about…").
- **Add your interests:** "Add your interests to get matched with mentors, members and review requests in your field." → **Add interests** (`/profile`, scrolled to interest areas).
- **New: Need help / Can help:** "New on NASIHA: ask for help or offer it. Find a mentor or a reviewer, or let members know what you can help with. You'll always find these under Your Nasiha and the + button." This is the one tile with **two primary buttons**, **Need help?** and **Can help?**, which open the same choices as in the list (§3.4). The career-stage styling from §3.4 applies.

**The launch tile and new members.** It has priority 7, below the other onboarding tiles. A new member works through welcome → introduce yourself first, and sees the launch tile only once those are done or have run their course, so they never get onboarding tiles back to back. The launch date is stored as `SiteSettings.helpButtonsLaunchedAt`, so the 60-day window starts when the feature is actually switched on, not when the code ships.

**Phase 2 relaunch.** When Knowledge Exchange ships, the same tile runs again under a new key, `launch:knowledge-exchange`, with new copy: "Now you can post a request and members in your field will offer to help." It shows to everyone, including members who opted out of the Phase 1 tile (a different key, and a genuinely new feature), with the same 2-showing, 60-day schedule. Its buttons go to `/exchange/new` and `/exchange?tab=can-help`.

**Dropped from the first draft:** "Unread messages" (the inbox badge already covers it) and "Events this week" (the "This week" strip already covers it).

**Personalization by `Profile.careerStage`** (`expert` | `early_career` | `student`; null is treated as `early_career`):
- `student` / `early_career`: "People to meet" picks members with `openTo: mentoring` and reads "Possible mentors in {interest}".
- `expert`: "People to meet" picks members with `openTo: being_mentored` and reads "Members looking for guidance in {interest}". The "Someone could use your help" card moves up to priority 2.
- **New members** see their pending onboarding tile at the top of the Your Nasiha list, between showings.

**Living alongside the profile-completion banner.** The persistent §4.3 banner stays as it is. The welcome tile complements it: it pops up at most 3 times and explains why the profile matters, while the banner names what's missing. While the banner is showing, "People to meet" is suppressed, because matching needs profile data.

### 3.4 The Your Nasiha list, plus Need help / Can help

Only one event pops up per visit, and standing suggestions never do, so every eligible card is also reachable on demand:

- **Your Nasiha button** at the end of the What's New filter row (next to `ThisWeekPill`). It shows a count of eligible cards, and nothing when the count is zero. Clicking it opens a popover (on mobile, a bottom sheet) containing:
  1. **Need help?** and **Can help?** buttons at the top. For students and early-career members Need help? is styled as the primary button; for experts, Can help? is.
  2. **Every eligible card**, in priority order, each with its action and ×. A card that has already popped up and been dismissed stays here until it is resolved; dismissing a pop-up only stops it from popping up again.
  3. A link to **Open dashboard** (`/dashboard`).
- **Compose (+) menu:** add **Get help** and **Offer help** entries to `ComposeFab`'s `ACTIONS`. They open the same Need help / Can help choices.

**Need help / Can help destinations in Phase 1** (before Knowledge Exchange exists). These point at existing routes, so the buttons are useful from day one and Phase 2 can retarget them later:

- **Need help?**
  - Find a mentor → `/members?openTo=mentoring` (pre-filtered on the member's interest areas)
  - Request a peer review → `/review-feedback/new`
  - Request a 1-1 meeting → `/inbox/new?mode=meeting`
  - Ask the community → `/post/new?forum=need-help`, posting to the Need help forum (§3.4.1)
- **Can help?**
  - Open review calls → `/review-feedback`, showing items with `seekingReviewers`
  - Members looking for guidance → `/members?openTo=being_mentored`
  - Let members know you can help → `/profile`, scrolled to the `openTo` field (adds `mentoring`)

`/members` currently reads only `?pane=` from the URL, so it can't be linked to with a filter already applied. Supporting `?openTo=` and `?interest=` there is part of Phase 1.

#### 3.4.1 The Need help forum and the Help wanted pill

Phase 1's public way to ask for help is an ordinary forum, rather than a new data type.

- **The forum.** A new `Forum`: name "Need help", slug `need-help`, `categoryId: null`, so it is open to every member, like General. It is added to the seed's `FORUMS` list and created on prod through the existing forum admin. It appears on `/forums` like any other forum, and members can follow it (`ForumFollow`) to be notified of new requests.
- **Posting.** `/post/new` learns a `?forum=<slug>` param that pre-selects the "Post to" chip; today the page always defaults to General. When the destination is Need help:
  - the **Category chip is required**. The seeded forums are organized by field, and Need help is not, so the thread's categories (`ForumThreadCategory`) are what place it in a field;
  - the title placeholder changes to "What do you need help with?".
- **Feed row.** A thread in `need-help` renders its header as **"{name} is asking for help"**, with a **Help wanted** badge. Its reply action reads **Help out**. This is keyed off the forum slug, with no new field.
- **Help wanted pill.** A new What's New filter pill, **Help wanted**, between Forum and Peer Review. It is a pseudo-type, not a new `FeedItemType` source:
  - `?type=help` maps to `forum_thread` items in the `need-help` forum, and in Phase 2 also to `help_request` items (§4.4);
  - Need help threads still appear under the **Forum** pill and in the unfiltered feed as usual;
  - in search mode the pill follows the existing rule: it shows only when it has matches.
- **Reaching helpers.** The "Someone could use your help" card (§3.3) also matches Need help threads, via their categories against the member's interest areas and expertise, under the key `help-thread:{threadId}`. That way a request reaches members in that field, not just whoever scrolls past.
- **"Only my communities": decided, always visible.** Need help threads show to every member, whatever their "only my communities" setting. Help requests are meant to reach as many potential helpers as possible. The forum has no field of its own (`categoryId: null`, like General), so the current feed and `isForumAccessibleToMember` logic already behave this way, and no filter change is needed. The thread's required category is used only for matching (the "Someone could use your help" card), never for hiding the thread. Verify during build that no community gate is accidentally applied through `ForumThreadCategory`.
- **Resolved state, deferred.** There's no "resolved" mark in Phase 1, so old requests look open. Once volume warrants it, add `ForumThread.resolvedAt DateTime?`. The author marks a thread resolved, the row reads "{name} got help", the badge goes away, and the Help wanted pill hides resolved threads by default.

### 3.5 Dismiss and acted-on

| Action | Effect | Persistence |
|---|---|---|
| **Primary button** | Goes to the feature; counts as acting on the card. | DB row, `acted`. The card never pops up again. Informational cards drop out of the list too; "waiting on you" cards leave the list once the item is resolved. |
| **Dismiss** (×, scrim click, Esc, swipe) | Closes the tile. | DB row, `dismissed`. That `cardKey` never pops up again. The card stays in the Your Nasiha list while it is still relevant. A *new* item (a new meeting request, a new volunteer offer) has a new key, so it can pop up. |
| **Dismiss an onboarding tile** | Closes the tile. | DB row, `dismissed`, with `showCount` incremented and `lastShownAt` set. It can pop up again on the §3.3 schedule. |
| **"Don't remind me"** (onboarding tiles only) | Closes the tile. | DB row, `opted_out`. Never pops up or appears in the list again. |
| **× on a card in the list** | Removes it from the list. | Same `dismissed` row, plus `hiddenFromList = true`. |

These are stored in the database rather than cookies, so a tile dismissed on the phone doesn't pop up again on the laptop. Only the one-per-visit flag and the daily cap stay on the device.

**New model:**

```prisma
enum EngagementCardOutcome {
  dismissed
  opted_out   // onboarding tiles' "Don't remind me"
  acted
}

model EngagementCardState {
  id             String                @id @default(cuid())
  userId         String
  user           User                  @relation(fields: [userId], references: [id], onDelete: Cascade)
  cardKey        String
  outcome        EngagementCardOutcome
  hiddenFromList Boolean               @default(false)
  showCount      Int                   @default(0)   // onboarding schedule
  lastShownAt    DateTime?                           // onboarding schedule
  updatedAt      DateTime              @updatedAt

  @@unique([userId, cardKey])
  @@index([userId])
  @@map("engagement_card_states")
}
```

Plus `User.lastWhatsNewVisitAt DateTime?` (§3.3).

- The row is upserted per `(userId, cardKey)`. A later `acted` overwrites an earlier `dismissed`.
- "Acted" is recorded by a server action fired when the card's link is clicked, before navigating; the navigation must not wait on it.
- Rows older than 180 days can be pruned. A pruned key belongs to an old item that won't be eligible again anyway.

### 3.6 Measuring it

Using the existing Umami setup (`lib/analytics.ts`), track:
- `your-nasiha-tile-shown`, `-tile-clicked`, `-tile-dismissed` (with the method: `x` / `scrim` / `esc` / `swipe`), `-tile-more-clicked`;
- `-list-opened`, `-need-help`, `-can-help`.

Include the `cardKey` *type* (the prefix only, never ids) and `careerStage`. This tells us which cards earn their place.

Success indicators to watch over the first 60 days after launch:
- **Tile click-through rate**, by card type.
- **Dismiss rate.** If more than about 70% of tiles are dismissed without a click, the interruptions aren't earning their keep. In that case, tighten which cards may pop up before loosening anything else.
- **Tiles per member per week.** This checks the premise that events are rare. If the typical member sees more than 3–4 a week, move the lowest-priority pop-up card types to list-only.
- **Onboarding completion.** For each onboarding tile, the share of members who finish (complete the profile, post an intro, add interests) within its window, and on which showing. If most finish on the 3rd showing, the repeats are earning their place. If "Don't remind me" is common on the 2nd, the spacing is too tight.
- Week-over-week change in meeting requests, review volunteer offers and new forum threads.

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
- **Your Nasiha:** the Need help? / Can help? buttons (list and + menu) now go to `/exchange/new` and `/exchange?tab=can-help`. A new priority-3 card, "Someone needs your expertise", sits alongside the review-call card. "Waiting on you" gains `help-offers:{requestId}`, and it pops up.
- **What's New feed:** a new `help_request` item type, sorted by `lastActivityAt` and shown under the existing **Help wanted** pill (§3.4.1) alongside Need help threads, with the same "{name} is asking for help" row style. It respects "only my communities" through each interest area's community mapping.
- **Notifications (§4.10):** `help_request_match`, `help_offer_received`, `help_offer_accepted`, each with a preference toggle in `/settings`.
- **Directory / profile:** a "Helped N members" count on profiles, from accepted offers.
- **Need help forum:** the request form offers "Also post to the community". When it's ticked, a linked thread is created in the Need help forum (like a Library item's discussion thread), and it serves as the request's public discussion. The forum and Knowledge Exchange are then one system, not two.
- **MCP server:** read and offer tools (`exchange_list_open`, `exchange_offer_help`) can follow later, using the existing two-step confirm pattern.

### 4.5 Explicitly not in Phase 2

- Knowledge Hours for an offer by itself. Credit only comes once the interaction happens through a meeting or a confirmed self-report, never for clicking "Offer".
- Public, signed-out visibility of help requests. They are members-only, like the browse pages.
- Restricted, invite-only requests. Use a direct meeting request for that.

## 5. Delivery plan

**Phase 1** (one feature, can ship in increments):
1. The `EngagementCardState` model and migration, plus a server-side `getEngagementCards(user)` that returns all eligible cards in priority order.
2. The centered tile on `/whats-new`, built on shadcn `Dialog`: the float-in, the one-per-visit and daily limits, dismissal (×, scrim, Esc, swipe) and acted-on, plus `User.lastWhatsNewVisitAt`. Pop-up cards at priorities 1–3 only.
3. The Your Nasiha button and list, plus the Need help / Can help destinations and the + menu entries (and `?openTo=` / `?interest=` support on `/members`).
3a. The Need help forum, `/post/new?forum=`, the "is asking for help" feed row, the Help wanted pill, and Need help threads in the "Someone could use your help" card.
4. "People to meet" and career-stage personalization. (The circle card waits for circles.)
5. The three onboarding tiles and the Need help / Can help launch tile, with their repeat schedule, "Don't remind me" and `SiteSettings.helpButtonsLaunchedAt`.
6. Umami events.

**Phase 2:**
1. `HelpRequest` / `HelpOffer` models and migration, plus the create form and `/exchange`.
2. Matching, notifications and rate limiting.
3. Acceptance → meeting request or inbox handoff.
4. Feed item type, Your Nasiha card, button retarget, and the `launch:knowledge-exchange` tile.
5. Settings toggles, profile count, and Meilisearch indexing of open requests.

## 6. Open questions

1. **Name.** "Your Nasiha" (recommended: personal, short) or "Community Hub"? It is used as the tile label and the filter-row button.
2. **Frequency limits.** Are one tile per visit and a daily cap of 3 right? Recommended: start there, and check the "tiles per member per week" measure (§3.6) after the first month.
3. **Tiles beyond What's New.** Should tiles also appear on other member pages (Library, Forums, Directory)? Recommended: not in Phase 1. Keep them on the landing page until the close rate shows they are welcome.
4. **Peer Review vs. Knowledge Exchange overlap.** Should "Request a peer review" become one *kind* of help request, or stay a separate feature? Recommended: keep them separate. Peer review is attached to a piece of content and can be published to the Library, which a help request isn't. Cross-link the two from the Need help? choices.
5. **Match notification cap.** Are 10 per request and 3 per helper per week right? Recommended: start this strict, because experts are the scarce resource, and loosen it if requests go unanswered.
6. **Friend tier.** Friend-tier members are excluded from the Directory (§4.5). Can they *post* help requests, offer help, both, or neither? Recommended: neither, for consistency with the Directory.
7. **Help requests and communities.** Should a request carry explicit communities, as Library items do, or derive them from its interest areas? Recommended: derive them, to keep the form short.

## 7. PRD.md changes (applied 2026-12-10)

- **§4.3:** note that the profile banner suppresses the "People to meet" card.
- **New §4.19, "Your Nasiha tiles":** Phase 1 behavior from §3 above.
- **New §4.20, "Knowledge Exchange":** Phase 2, from §4 above.
- **§4.13 Forums:** the Need help forum, the required category, the "is asking for help" row and the Help wanted pill (§3.4.1).
- **§4.17 Circles:** note that the "New circle for you" tile depends on circles being built.
- **§4.10:** the three new notification types, and a note that "waiting on you" items also pop up once as a tile.
- **§5 IA:** add `/exchange`, `/exchange/new`, `/exchange/[id]`. Note that `/whats-new` carries the tile and the Your Nasiha button.
- **§7:** `EngagementCardState`, `HelpRequest`, `HelpOffer`.
- **§11:** add the open questions from §6.
- **§12:** acceptance criteria for the centered float-in tile, which cards may pop up, one-per-visit and daily limits, every way to dismiss (swipe included), dismiss/acted-on applying across devices, focus handling, the Your Nasiha list, career-stage personalization, and the help-request lifecycle.

## 8. Rejected alternative: make `/dashboard` the landing page

The earlier proposal was to redirect sign-in to a redesigned `/dashboard` and rename What's New to "Discussions". It was rejected for three reasons:
- It moves members away from the feed they already know, and the feed is where curated articles, circles and announcements already appear.
- "Discussions" would collide with **Forums**, which is where discussions already happen. Members would face two near-identical destinations.
- The tile approach gets the same engagement result. It reuses the dashboard's data without the redirect, the rename or rewriting the §4.3 first-sign-in copy.
