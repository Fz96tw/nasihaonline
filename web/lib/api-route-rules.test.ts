// Guard tests for three Planwright invariants that cover every API route:
//   server-side-auth    — routes check auth/role on the server
//   api-zod-validation  — request bodies are validated with Zod
//   files-signed-urls   — stored files only reach browsers through the app,
//                         after an access check or by an unguessable key
//
// These read web/app/api and the storage modules' source. Every exception is
// listed below with its reason, so a new public route, unvalidated body or
// unchecked file route fails here until someone reviews it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");

function files(dir: string, keep: (path: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "generated" ? [] : files(path, keep);
    return keep(path) ? [path] : [];
  });
}

const read = (path: string) => readFileSync(join(WEB, path), "utf8");

/** Every API route, keyed by its path under app/api (e.g. "events/[id]/cancel"). */
const routes = new Map(
  files(join(WEB, "app/api"), (path) => path.endsWith("/route.ts")).map((path) => [
    relative(join(WEB, "app/api"), dirname(path)),
    readFileSync(path, "utf8"),
  ]),
);

const route = (path: string) => {
  const text = routes.get(path);
  assert.ok(text !== undefined, `app/api/${path}/route.ts is listed here but doesn't exist`);
  return text;
};

const methods = (text: string) => Array.from(text.matchAll(/export (?:async )?function (GET|POST|PUT|PATCH|DELETE)\b/g)).map((m) => m[1]);
const AUTH_CALL = /\b(requireUser|requireRole|requireTier|getSessionUser|getOptionalUser|withAdmin|withCuratedAdmin)\(/;

// --- server-side-auth -------------------------------------------------------

/** Routes with no session check, and what protects any that accept data. */
const PUBLIC_ROUTES: Record<string, { reason: string; protection?: RegExp }> = {
  "announcements/hero/[...key]": { reason: "public image, random key" },
  "curated-articles/image/[...key]": { reason: "public image, random key" },
  "events/hero/[...key]": { reason: "public image, random key" },
  "library/hero/[...key]": { reason: "public image, random key" },
  "meet/message-image/[...key]": { reason: "waiting-room image guests see, random key" },
  "profile/photo/[...key]": { reason: "public avatar, random key" },
  "recording-template/photo/[identity]": {
    reason: "avatars for the egress recorder, which has no session; only for someone in the room",
    protection: /\bverifyRecorderToken\(/,
  },
  "surveys/hero/[...key]": { reason: "public image, random key" },
  "team/photo/[...key]": { reason: "public team photo, random key" },
  "team": { reason: "public Our Team page data" },
  "csrf": { reason: "issues the CSRF token" },
  "health": { reason: "uptime check" },
  "example": { reason: "rate-limit demo left from the scaffold; unused, ignores its body", protection: /\brateLimit\(/ },
  "public-session-reminders": { reason: "public events starting soon, no meeting links" },
  "applications": { reason: "membership applications from signed-out visitors", protection: /\brateLimit\(/ },
  "events/[id]/guest-join": { reason: "external guest join", protection: /token/i },
  "events/[id]/meeting/guest-name": { reason: "external guest display name", protection: /token/i },
  "surveys/respond/[token]": { reason: "survey response by emailed token", protection: /token/i },
  "unsubscribe/digest": { reason: "one-click unsubscribe by emailed token", protection: /token/i },
  "webhooks/clerk": { reason: "Clerk webhook", protection: /\bverifyWebhook\(/ },
  "webhooks/livekit": { reason: "LiveKit webhook", protection: /\bverifyLiveKitWebhook\(|WebhookReceiver/ },
  "webhooks/stripe": { reason: "Stripe webhook", protection: /constructEvent\(/ },
};

describe("API routes: server-side auth", () => {
  test("[INV:server-side-auth] every API route checks the session on the server, except reviewed public routes", () => {
    for (const [path, text] of Array.from(routes)) {
      if (path in PUBLIC_ROUTES) continue;
      assert.match(text, AUTH_CALL, `app/api/${path} has no server-side auth check; add one or list it in PUBLIC_ROUTES with a reason`);
    }
  });

  test("[INV:server-side-auth] public routes that accept data verify a signature, token or rate limit", () => {
    for (const [path, { protection }] of Object.entries(PUBLIC_ROUTES)) {
      const text = route(path);
      const writes = methods(text).filter((method) => method !== "GET");
      if (writes.length === 0) continue;
      assert.ok(protection, `public app/api/${path} accepts ${writes.join("/")} but lists no protection`);
      assert.match(text, protection, `public app/api/${path} lost its ${protection} check`);
    }
  });

  test("[INV:server-side-auth] every /api/admin route requires the admin role", () => {
    for (const [path, text] of Array.from(routes)) {
      if (!path.startsWith("admin/")) continue;
      const roleChecks = Array.from(text.matchAll(/requireRole\(\[([^\]]*)\]/g)).map((m) => m[1]);
      const wrapped = /\b(withAdmin|withCuratedAdmin)\(/.test(text);
      assert.ok(roleChecks.length > 0 || wrapped, `app/api/${path} doesn't require a role`);
      for (const roles of roleChecks) assert.match(roles, /Role\.admin/, `app/api/${path} allows roles without admin: [${roles}]`);
    }
  });
});

// --- api-zod-validation -----------------------------------------------------

const READS_BODY = /\b(?:request|req)\.(json|formData)\(\)/;
const ZOD_PARSE = /\.safeParse\(|\.parse\(|\bparseBody\(|\bparseCuratedBody\(/;

/** File uploads: the body is a single File, type-checked here and validated as an image in lib/storage. */
const UPLOAD_ROUTES = ["admin/users/[id]/profile/avatar", "forums/post-image", "inbox/message-image", "library/body-image", "profile/avatar"];

/**
 * Known gaps: routes that read text/JSON fields with hand-written checks
 * instead of Zod. Empty since all seven were converted; don't add to it.
 */
const KNOWN_ZOD_GAPS: string[] = [];

describe("API routes: Zod validation", () => {
  test("[INV:api-zod-validation] every route that reads a request body validates it with Zod, apart from file uploads and listed gaps", () => {
    for (const [path, text] of Array.from(routes)) {
      if (!READS_BODY.test(text) || ZOD_PARSE.test(text)) continue;
      if (UPLOAD_ROUTES.includes(path)) {
        assert.match(text, /instanceof File/, `upload route app/api/${path} must check it received a File`);
        continue;
      }
      assert.ok(KNOWN_ZOD_GAPS.includes(path), `app/api/${path} reads a request body without Zod validation`);
    }
  });

  test("[INV:api-zod-validation] the known-gap list only holds routes that still lack Zod", () => {
    for (const path of KNOWN_ZOD_GAPS) {
      const text = route(path);
      assert.ok(READS_BODY.test(text) && !ZOD_PARSE.test(text), `app/api/${path} now validates with Zod; remove it from KNOWN_ZOD_GAPS`);
    }
  });
});

// --- files-signed-urls ------------------------------------------------------

/**
 * Public image routes and the only key prefixes each may serve. Avatars have
 * their own all-public bucket. blog-hero/ is the prefix Library items got
 * before Blog merged into the Library.
 */
const PUBLIC_IMAGE_PREFIX: Record<string, string[] | "avatars-bucket"> = {
  "announcements/hero/[...key]": ["announcement-hero/"],
  "curated-articles/image/[...key]": ["CURATED_ARTICLE_IMAGE_PREFIX"],
  "events/hero/[...key]": ["event-hero/"],
  "library/hero/[...key]": ["library-hero/", "blog-hero/"],
  "meet/message-image/[...key]": ["meeting-message/"],
  "surveys/hero/[...key]": ["survey-hero/"],
  "profile/photo/[...key]": "avatars-bucket",
  "recording-template/photo/[identity]": "avatars-bucket",
  "team/photo/[...key]": "avatars-bucket",
};

const STORAGE_MODULES = ["lib/storage.ts", "lib/recordings-storage.ts", "lib/curated-article-fetch.ts"];
const IMPORTS_STORAGE = /from "@\/lib\/(storage|recordings-storage|pasted-images-server)"/;

describe("Stored files", () => {
  test("[INV:files-signed-urls] every route that serves a stored file checks access, unless it's a reviewed public image route", () => {
    for (const [path, text] of Array.from(routes)) {
      if (!IMPORTS_STORAGE.test(text) || !methods(text).includes("GET")) continue;
      if (path in PUBLIC_IMAGE_PREFIX) continue;
      assert.match(text, AUTH_CALL, `app/api/${path} serves a stored file without an access check`);
    }
  });

  test("[INV:files-signed-urls] public image routes only serve their own image prefix, never private pasted images", () => {
    for (const [path, prefix] of Object.entries(PUBLIC_IMAGE_PREFIX)) {
      const text = route(path);
      if (prefix === "avatars-bucket") {
        assert.match(text, /\bgetAvatarObject\(/, `app/api/${path} should read only the avatars bucket`);
        continue;
      }
      for (const allowed of prefix) {
        const guard = new RegExp(`startsWith\\(\\s*(?:"${allowed}"|${allowed})\\s*\\)`);
        assert.match(text, guard, `app/api/${path} serves any attachments key; restrict it to ${prefix.join(" / ")}`);
      }
      const others = Array.from(text.matchAll(/startsWith\(\s*"([^"]+)"\s*\)/g)).map((m) => m[1]).filter((p) => !prefix.includes(p));
      assert.deepEqual(others, [], `app/api/${path} also serves ${others.join(", ")}`);
    }
  });

  test("[INV:files-signed-urls] the avatars bucket only ever holds public profile and team photos", () => {
    const storage = read("lib/storage.ts");
    const avatarKeys = Array.from(storage.matchAll(/const key = `([a-z-]+)\//g)).map((m) => m[1]);
    for (const [, key] of Array.from(storage.matchAll(/putObject\(BUCKET_AVATARS, (\w+)/g))) assert.equal(key, "key");
    assert.ok(avatarKeys.includes("team") && avatarKeys.includes("profile"));
    const avatarUploads = storage.split(/(?=export async function )/).filter((fn) => fn.includes("putObject(BUCKET_AVATARS"));
    for (const fn of avatarUploads) assert.match(fn, /const key = `(team|profile)\//, "only team/ and profile/ images go in the avatars bucket");
  });

  test("[INV:files-signed-urls] every stored object gets a random, unguessable key", () => {
    for (const storageModule of STORAGE_MODULES) {
      const text = read(storageModule);
      for (const [statement] of Array.from(text.matchAll(/const (?:key|objectKey) = `[^`]*`/g))) {
        assert.match(statement, /crypto\.randomUUID\(\)/, `${storageModule}: ${statement}`);
      }
    }
  });

  test("[INV:files-signed-urls] only the storage modules talk to MinIO, and signed links are short-lived recording links", () => {
    const sources = files(WEB, (path) => /\.(ts|tsx)$/.test(path) && !path.endsWith(".test.ts"))
      .map((path) => relative(WEB, path))
      .filter((path) => /^(app|lib|components|scripts)\//.test(path));
    for (const path of sources) {
      if (STORAGE_MODULES.includes(path)) continue;
      const text = read(path);
      assert.doesNotMatch(text, /from "minio"|MINIO_ENDPOINT/, `${path} talks to MinIO directly`);
      assert.doesNotMatch(text, /\bpresigned(Get|Put)Object\(/, `${path} mints a presigned URL`);
    }
    for (const storageModule of STORAGE_MODULES.filter((m) => m !== "lib/recordings-storage.ts")) {
      assert.doesNotMatch(read(storageModule), /\bpresigned(Get|Put)Object\(/, `${storageModule} mints a presigned URL`);
    }
    const expiry = read("lib/recordings-storage.ts").match(/PRESIGN_EXPIRY_SECONDS = ([\d\s*]+);/)?.[1];
    assert.ok(expiry, "recording links need an explicit expiry");
    assert.ok(Function(`return ${expiry}`)() <= 15 * 60, `recording links last ${expiry}s, more than 15 minutes`);
  });
});
