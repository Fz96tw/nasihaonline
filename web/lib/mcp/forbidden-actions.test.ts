// Guard test for Planwright invariant mcp-forbidden-actions
// (docs/mcp-design.md §4): MCP never resolves, adjusts or earns Knowledge
// Hours, approves applications, changes roles/tiers/suspensions, moderates,
// submits or publishes, edits or deletes content, or broadcasts.
//
// MCP code can only cause one of those effects by calling a web function or
// writing to the database itself, so this reads lib/mcp's source and checks
// both against reviewed allowlists. Adding a tool, a server import or a
// direct write fails here until someone reviews it and updates the lists.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const MCP_DIR = dirname(fileURLToPath(import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

const sources = sourceFiles(MCP_DIR).map((path) => ({
  file: relative(MCP_DIR, path),
  text: readFileSync(path, "utf8"),
}));

/** The only tools allowed to change anything (all two-step, see confirm.ts). */
const WRITE_TOOLS = [
  "comment_create",
  "events_create_draft",
  "events_rsvp",
  "forum_create_thread",
  "forum_reply",
  "hours_log_contribution",
  "inbox_reply",
  "inbox_send_message",
  "library_create_draft",
  "meeting_request_create",
  "review_add_feedback",
];

/**
 * Every web (non-MCP) server function MCP may call. Reads, error classes, and
 * the write paths behind WRITE_TOOLS: each creates a pending/draft item or a
 * single post, message, RSVP or request, exactly as the web does.
 */
const ALLOWED_SERVER_IMPORTS: Record<string, string[]> = {
  "@/lib/audit-server": ["recordAdminAction"],
  "@/lib/contributions-server": ["ContributionError", "getContributionHistory", "getContributionSummary", "logSelfReportedContribution"],
  "@/lib/curated-articles-server": ["CuratedArticleError", "startCuratedArticleDiscussion"],
  "@/lib/events-server": ["EventError", "createEvent", "getEventsForViewer", "getMemberEventById", "rsvpGoingToEvent", "rsvpToEvent", "startEventDiscussion"],
  "@/lib/feed-server": ["getFeedPage"],
  "@/lib/forums-server": ["ForumError", "createForumPost", "createForumThread", "getForumBySlug", "getForumCategories", "getForumThreadDetail"],
  "@/lib/inbox-server": ["InboxAccessError", "SendMessageError", "getInboxList", "getThreadForUser", "sendMessage"],
  "@/lib/library-server": ["KnowledgeItemError", "createKnowledgeItem", "getPublishedKnowledgeItemById", "getPublishedKnowledgeItems", "getReviewQueue", "startKnowledgeItemDiscussion"],
  "@/lib/meeting-requests-server": ["MeetingRequestError", "createMeetingRequest"],
  "@/lib/members-server": ["getDirectoryMemberById", "getDirectoryMembers", "getSharedContext", "searchDirectoryMembers"],
  "@/lib/moderation-server": ["getFlaggedContent"],
  "@/lib/quick-recordings-server": ["QuickRecordingError"],
  "@/lib/reports-server": ["getCommunityHealthReport", "getKnowledgeExchangeReport", "getOrganizationalHealthReport"],
  "@/lib/review-server": ["ReviewItemError", "getMySubmissions", "getReviewComments", "getReviewItemDetail", "getSeekingReviewersFeed", "getSharedWithMe", "postReviewComment"],
  // Read-only: resolves skill names to catalog ids for forum_create_thread's optional help-request skills.
  "@/lib/skills-server": ["skillsByName"],
};

/** Web functions that perform a forbidden action; MCP must never mention them. */
const FORBIDDEN_FUNCTIONS = [
  // Knowledge Hours: resolving, adjusting, earning or removing credit
  "resolveContribution", "createLedgerAdjustment", "autoCreditMeetingAttendance", "autoCreditFinishedRoom", "removeAttendeeCredit", "rejectPendingOlderThan",
  // Roles, tiers, suspensions, guests
  "syncUserRoleTierToClerk", "approveGuest",
  // Moderation
  "flagForumPost", "flagKnowledgeItem", "flagReviewComment", "resolveFlaggedKnowledgeItem", "resolveForumPostFlag", "bulkRejectCuratedArticles",
  // Submitting or publishing
  "publishEventDraft", "publishReviewItemToLibrary", "publishAnnouncementDraft",
  // Editing or deleting content
  "updateKnowledgeItem", "updateForumPost", "updateForumThread", "updateEvent", "updateReviewItem", "updateReviewComment", "updateMemberProfile", "editInboxMessage",
  "deleteKnowledgeItem", "deleteForumPost", "deleteForumThread", "deleteEventDraft", "deleteReviewItem", "deleteQuickRecording",
  // Broadcasts
  "createAndSendAnnouncement", "sendAnnouncementEmail", "retractAnnouncement",
];

/** Name prefixes that signal a forbidden action in any server import. */
const FORBIDDEN_NAME = /^(approve|reject|resolve|adjust|award|suspend|setRole|publish|update|edit|delete|remove|flag|retract|broadcast|createAndSend|bulk)/;

/** The only tables MCP code writes to directly. */
const ALLOWED_DIRECT_WRITES = ["mcpCallLog", "mcpClientGrant"];

function serverImports() {
  const found: { file: string; importedFrom: string; name: string }[] = [];
  const pattern = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*"(@\/lib\/[^"]+)"/g;
  for (const { file, text } of sources) {
    for (const match of Array.from(text.matchAll(pattern))) {
      const [, typeOnly, names, importedFrom] = match;
      if (typeOnly || importedFrom.startsWith("@/lib/mcp/") || !/-server$/.test(importedFrom)) continue;
      for (const raw of names.split(",")) {
        const name = raw.trim().split(/\s+as\s+/)[0];
        if (name && !name.startsWith("type ")) found.push({ file, importedFrom, name });
      }
    }
  }
  return found;
}

/** A tool's name: a string literal, or a string constant declared in lib/mcp. */
function toolName(block: string, file: string): string {
  const match = block.match(/name:\s*(?:"([^"]+)"|([A-Z_]+))/);
  if (match?.[1]) return match[1];
  const constant = match?.[2];
  const value = constant && sources.map(({ text }) => text.match(new RegExp(`const ${constant} = "([^"]+)"`))?.[1]).find(Boolean);
  assert.ok(value, `${file}: can't work out a tool's name`);
  return value;
}

function declaredTools() {
  const tools: { name: string; writer: boolean; kind?: string; readOnly: boolean; file: string }[] = [];
  for (const { file, text } of sources) {
    for (const block of text.split(/(?=export const \w+ = define(?:Write)?Tool\()/)) {
      const head = block.match(/^export const \w+ = define(Write)?Tool\(/);
      if (!head) continue;
      tools.push({
        name: toolName(block, file),
        writer: !!head[1],
        kind: block.match(/kind:\s*"([a-z]+)"/)?.[1],
        readOnly: /readOnlyHint:\s*true/.test(block),
        file,
      });
    }
  }
  return tools;
}

describe("MCP forbidden actions", () => {
  test("[INV:mcp-forbidden-actions] only the reviewed write tools can change anything; every other tool is declared read-only", () => {
    const tools = declaredTools();
    assert.ok(tools.length >= 30, `expected the full tool catalogue, found ${tools.length}`);
    assert.deepEqual(tools.filter((tool) => tool.writer).map((tool) => tool.name).sort(), WRITE_TOOLS);
    for (const tool of tools.filter((t) => !t.writer)) {
      assert.ok(tool.readOnly, `${tool.name} (${tool.file}) must be declared readOnlyHint: true`);
      assert.ok(tool.kind === "read" || tool.kind === "admin", `${tool.name} (${tool.file}) must be kind "read" or "admin"`);
    }
  });

  test("[INV:mcp-forbidden-actions] MCP only calls reviewed web functions, never ones that resolve Hours, approve, moderate, publish, edit, delete or broadcast", () => {
    for (const { file, importedFrom, name } of serverImports()) {
      assert.ok(ALLOWED_SERVER_IMPORTS[importedFrom]?.includes(name), `${file} imports ${name} from ${importedFrom}, which isn't on the reviewed list`);
      assert.doesNotMatch(name, FORBIDDEN_NAME, `${file} imports ${name} from ${importedFrom}`);
    }
    for (const { file, text } of sources) {
      for (const name of FORBIDDEN_FUNCTIONS) {
        assert.doesNotMatch(text, new RegExp(`\\b${name}\\b`), `${file} refers to ${name}`);
      }
    }
  });

  test("[INV:mcp-forbidden-actions] MCP writes directly only to its own call-log and client-grant tables", () => {
    const write = /\b(?:db|tx)\.(\w+)\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\(/g;
    for (const { file, text } of sources) {
      for (const [, model] of Array.from(text.matchAll(write))) {
        assert.ok(ALLOWED_DIRECT_WRITES.includes(model), `${file} writes to ${model} directly`);
      }
    }
  });

  test("[INV:mcp-forbidden-actions] MCP never imports route handlers, calls the site's own API or runs raw SQL writes", () => {
    for (const { file, text } of sources) {
      assert.doesNotMatch(text, /from\s+"@\/app\//, `${file} imports app/ route code`);
      assert.doesNotMatch(text, /\bfetch\(/, `${file} makes an HTTP request`);
      assert.doesNotMatch(text, /\$executeRaw/, `${file} runs raw SQL`);
      assert.doesNotMatch(text, /import\(\s*["'`]@\/lib\/[^"'`]+-server/, `${file} dynamically imports a server module`);
    }
  });
});
