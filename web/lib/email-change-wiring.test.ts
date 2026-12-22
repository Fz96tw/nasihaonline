// Source-level guards for the sign-in email change wiring (PRD §4.11) that
// isn't a pure function: the Settings tab and form, the member and admin
// routes, and the admin card. Same approach as spotlight-wiring.test.ts:
// read the source and pin the mechanism. The rules themselves are tested in
// email-change.test.ts; the database side in email-change.db.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(WEB, path), "utf8");

const settingsPage = read("app/(member)/settings/page.tsx");
const settingsTabs = read("components/settings/settings-tabs.tsx");
const form = read("components/settings/email-change-form.tsx");
const memberRoute = read("app/api/me/email/route.ts");
const adminRoute = read("app/api/admin/users/[id]/route.ts");
const adminPage = read("app/admin/users/[id]/page.tsx");
const adminCard = read("components/admin/user-detail-actions.tsx");
const server = read("lib/email-change-server.ts");

describe("member: Settings → Change Email", () => {
  test("[AC:02c4eb54:ac_1] Settings has a Change Email tab showing the form with the member's current address", () => {
    assert.match(settingsTabs, /<TabsTrigger value="email">Change Email<\/TabsTrigger>/);
    assert.match(settingsTabs, /<TabsContent value="email">\{emailContent\}<\/TabsContent>/);
    assert.match(settingsPage, /"email"/);
    assert.match(settingsPage, /<EmailChangeForm currentEmail=\{user\.email\} initialPendingEmail=\{pendingEmailChange\} \/>/);
  });

  test("[AC:02c4eb54:ac_1] the form sends the new address + current password, then the code, to /api/me/email", () => {
    assert.match(form, /fetch\("\/api\/me\/email"/);
    assert.match(form, /"x-csrf-token": csrfToken/);
    assert.match(form, /action: "start",\s*newEmail: values\.newEmail,\s*currentPassword:/);
    assert.match(form, /action: "confirm", code: values\.code/);
    assert.match(form, /autoComplete="current-password"/);
    assert.match(form, /autoComplete="one-time-code"/);
  });

  test("[AC:02c4eb54:ac_1] the route only ever changes the signed-in member's own account", () => {
    assert.match(memberRoute, /user = await requireUser\(\)/);
    assert.match(memberRoute, /emailChangeActionSchema\.safeParse/);
    assert.match(memberRoute, /requestEmailChange\(user, \{/);
    assert.match(memberRoute, /confirmEmailChange\(user, parsed\.data\.code\)/);
    assert.doesNotMatch(memberRoute, /userId|params/);
  });

  test("[AC:02c4eb54:ac_2] a wrong password or an address in use comes back as a message on that field", () => {
    assert.match(memberRoute, /WrongPasswordError\)[\s\S]*?field: "currentPassword"/);
    assert.match(memberRoute, /EmailInUseError\)[\s\S]*?field: "newEmail" \}, \{ status: 409 \}/);
    assert.match(form, /payload\?\.field === "currentPassword" \|\| payload\?\.field === "newEmail"/);
    assert.match(form, /startForm\.setError\(payload\.field/);
  });

  test("[AC:02c4eb54:ac_3] too many codes is a 429, and an expired or used-up code sends the member back to the first step", () => {
    assert.match(memberRoute, /EmailChangeRateLimitedError\)[\s\S]*?status: 429/);
    assert.match(form, /if \(\/start again\/i\.test\(message\)\) \{\s*setPendingEmail\(null\);/);
  });

  test("[AC:02c4eb54:ac_4] a failed code email is shown to the member, not swallowed", () => {
    assert.match(memberRoute, /error instanceof EmailChangeError\)[\s\S]*?status: 400/);
    assert.match(form, /setSubmitError\(message\)/);
  });
});

describe("admin: /admin/users/[id]", () => {
  test("[AC:02c4eb54:ac_5] only admins can change a member's email, with no code, through the audited helper", () => {
    assert.match(adminRoute, /admin = await requireRole\(\[Role\.admin\]\)/);
    assert.match(adminRoute, /parsed\.data\.action === "change_email"/);
    assert.match(adminRoute, /adminChangeMemberEmail\(admin, target, parsed\.data\.newEmail\)/);
    assert.match(server, /applyEmailChange\(deps, target, newEmail, \{ changedByAdmin: true \}\)/);
    assert.match(server, /action: "user\.email_changed"/);
    assert.match(server, /metadata: \{ from: target\.email, to: updated\.email \}/);
  });

  test("[AC:02c4eb54:ac_5] the user page shows a Sign-in email card that sends change_email", () => {
    assert.match(adminPage, /email=\{user\.email\}/);
    assert.match(adminCard, /Sign-in email/);
    assert.match(adminCard, /action: "change_email", newEmail: next/);
    assert.match(adminCard, /window\.confirm\(/);
  });
});
