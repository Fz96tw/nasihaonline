// The five public image proxies (event/announcement/survey/library hero,
// meeting-message image) read from the attachments bucket, which also holds
// private pasted images. Each must refuse any key outside its own prefix
// before touching storage, so a private image is only reachable through its
// access-checked route. Calls the real handlers via a tsx helper.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

const OWN_PREFIX: Record<string, string[]> = {
  announcementHero: ["announcement-hero/"],
  eventHero: ["event-hero/"],
  libraryHero: ["library-hero/", "blog-hero/"],
  meetingMessageImage: ["meeting-message/"],
  surveyHero: ["survey-hero/"],
};

const PRIVATE_KEYS = [
  "forum-post-image/user1/abc.png",
  "inbox-message-image/user1/abc.png",
  "library-body-image/user1/abc.png",
];

function statuses(keys: string[]): Record<string, Record<string, number | "storage">> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(
    "npx",
    ["--no-install", "tsx", "lib/test-support/public-image-route-statuses.ts", JSON.stringify(keys)],
    {
      cwd: WEB_DIR,
      encoding: "utf8",
      env: {
        ...env,
        NODE_OPTIONS: "--require ./lib/test-support/stub-server-only.cjs",
        MINIO_ENDPOINT: "127.0.0.1",
        MINIO_PORT: "1",
        MINIO_USE_SSL: "false",
        MINIO_ACCESS_KEY: "test",
        MINIO_SECRET_KEY: "testtesttest",
      },
    },
  );
  return JSON.parse(out.trim().split("\n").at(-1) ?? "{}");
}

describe("public image routes", () => {
  const ownKeys = Object.values(OWN_PREFIX).flat().map((prefix) => `${prefix}abc.png`);
  const traversal = Object.values(OWN_PREFIX).flat().map((prefix) => `${prefix}../forum-post-image/user1/abc.png`);
  const result = statuses([...PRIVATE_KEYS, ...ownKeys, ...traversal]);

  test("[AC:ccae3bd7:ac_5] every public image route answers 404 for private pasted images and other routes' images, without reaching storage", () => {
    for (const [route, prefixes] of Object.entries(OWN_PREFIX)) {
      const foreign = [...PRIVATE_KEYS, ...ownKeys.filter((key) => !prefixes.some((prefix) => key.startsWith(prefix)))];
      for (const key of foreign) assert.equal(result[route]?.[key], 404, `${route} served ${key}`);
    }
  });

  test("[AC:ccae3bd7:ac_5] a '..' in the key is refused even after an allowed prefix", () => {
    for (const route of Object.keys(OWN_PREFIX)) {
      for (const key of traversal) assert.equal(result[route]?.[key], 404, `${route} served ${key}`);
    }
  });

  test("[AC:ccae3bd7:ac_5] each route still looks up its own images in storage", () => {
    for (const [route, prefixes] of Object.entries(OWN_PREFIX)) {
      for (const prefix of prefixes) assert.equal(result[route]?.[`${prefix}abc.png`], "storage", `${route} refused its own ${prefix} key`);
    }
  });
});
