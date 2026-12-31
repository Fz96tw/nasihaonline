// Source-level guards for the Friend → full-tier upgrade wiring (PRD §3.5)
// that isn't a pure function: the links from the Friend's welcome post and
// profile notes, the member route's auth, and the admin queue's upgrade
// badge. Same approach as spotlight-wiring.test.ts: read the source and pin
// the mechanism. The rules themselves are tested against a database in
// tier-upgrade.db.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(WEB, path), "utf8");

describe("Friend upgrade request wiring", () => {
  test("[AC:3eadd16d:ac_5] the Friend welcome self view and the Friend no-Inbox notes link to the upgrade request", () => {
    assert.match(read("lib/tier-upgrade.ts"), /UPGRADE_PATH = "\/profile\/upgrade"/);

    const selfView = read("lib/welcome-self-view.ts");
    assert.match(selfView, /const upgradeLink = .*\$\{UPGRADE_PATH\}/);
    // Only the Friend (non-Inbox) branch carries the upgrade link.
    const [inboxBranch, friendBranch] = selfView.split("body: canBeMessaged")[1].split("\n      : ");
    assert.doesNotMatch(inboxBranch, /upgradeLink/);
    assert.match(friendBranch, /\$\{upgradeLink\}/);

    const cardActions = read("components/members/member-card-actions.tsx");
    assert.match(cardActions, /showHelper && isFriendTier && isSelf && \([\s\S]*?href=\{UPGRADE_PATH\}/);

    const profilePage = read("app/(member)/profile/page.tsx");
    assert.match(profilePage, /user\.tier === Tier\.friend && \([\s\S]*?href=\{UPGRADE_PATH\}/);

    assert.match(read("app/(member)/profile/upgrade/page.tsx"), /<TierUpgradeForm /);
  });

  test("[AC:3eadd16d:ac_7] the upgrade route requires a session before anything else and takes the account from it", () => {
    const route = read("app/api/me/tier-upgrade/route.ts");
    const body = route.split("export async function POST")[1];
    assert.ok(body, "POST handler exists");
    // requireUser (401 signed out) runs before the body is parsed or anything is written.
    assert.ok(body.indexOf("requireUser()") < body.indexOf("safeParse"));
    assert.ok(body.indexOf("requireUser()") < body.indexOf("submitTierUpgradeRequest"));
    assert.match(body, /authErrorResponse\(error\)/);
    // The Friend-only 403 / pending 409 come from the server function's error.
    assert.match(body, /error instanceof TierUpgradeError[\s\S]*status: error\.status/);
    assert.match(body, /submitTierUpgradeRequest\(user, parsed\.data\)/);
    // The schema has no email or user id: the account always comes from the session.
    const schemaKeys = read("lib/validation/tier-upgrade.ts")
      .split("z.object({")[1]
      .split("\n})")[0]
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    assert.doesNotMatch(schemaKeys, /\bemail\b|userId/);
  });

  test("[AC:3eadd16d:ac_2] the admin applications list and detail page mark upgrade requests", () => {
    assert.match(read("app/admin/applications/page.tsx"), /application\.upgradeFromUserId && \([\s\S]*?Upgrade\s*<\/Badge>/);
    const detail = read("app/admin/applications/[id]/page.tsx");
    assert.match(detail, /Upgrade from Friend/);
    assert.match(detail, /isUpgrade=\{!!application\.upgradeFromUserId\}/);
    // Upgrades have no invite to resend.
    assert.match(detail, /application\.status === "approved" && !application\.upgradeFromUserId && \(\s*<AdminResendInviteButton/);
    // The admin review route branches before the Clerk-invite approval path.
    const review = read("app/api/admin/applications/[id]/route.ts");
    assert.ok(review.indexOf("if (application.upgradeFromUserId)") < review.indexOf("provisionMemberAccount("));
  });
});
