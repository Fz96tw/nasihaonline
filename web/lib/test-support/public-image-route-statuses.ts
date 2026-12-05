// Helper for lib/public-image-routes.test.ts, run with tsx so the routes'
// `@/` imports resolve. The test points MinIO at a closed port, so a key
// that gets past a route's prefix check fails with "storage" instead of
// answering 404 like a missing object would. Prints one JSON object:
// { "<route>": { "<key>": <status> | "storage" } }.
import { GET as announcementHero } from "@/app/api/announcements/hero/[...key]/route";
import { GET as eventHero } from "@/app/api/events/hero/[...key]/route";
import { GET as libraryHero } from "@/app/api/library/hero/[...key]/route";
import { GET as meetingMessageImage } from "@/app/api/meet/message-image/[...key]/route";
import { GET as surveyHero } from "@/app/api/surveys/hero/[...key]/route";

const routes = { announcementHero, eventHero, libraryHero, meetingMessageImage, surveyHero };
const keys: string[] = JSON.parse(process.argv[2] ?? "[]");

async function main() {
  const result: Record<string, Record<string, number | "storage">> = {};
  for (const [name, GET] of Object.entries(routes)) {
    result[name] = {};
    for (const key of keys) {
      try {
        const response = await GET(new Request(`http://localhost/x/${key}`), { params: { key: key.split("/") } });
        result[name][key] = response.status;
      } catch {
        result[name][key] = "storage";
      }
    }
  }
  console.log(JSON.stringify(result));
}

void main();
