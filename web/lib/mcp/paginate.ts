// Cursor pagination for MCP list tools (docs/mcp-design.md §4 conventions:
// `limit` default 20, max 50, opaque `cursor`). The domain helpers the tools
// reuse return already-visibility-filtered arrays, so paging is an offset
// into that array, encoded opaquely so clients don't build cursors themselves.
// Pure — unit-tested without db.

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

export type Page<T> = { items: T[]; nextCursor: string | null; total: number };

export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url");
}

/** Returns the offset a cursor points at, or null for a malformed cursor. */
export function decodeCursor(cursor: string | undefined | null): number | null {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o?: unknown };
    return typeof parsed.o === "number" && Number.isInteger(parsed.o) && parsed.o >= 0 ? parsed.o : null;
  } catch {
    return null;
  }
}

export function paginate<T>(items: T[], params: { limit?: number; cursor?: string | null }): Page<T> | null {
  const offset = decodeCursor(params.cursor);
  if (offset === null) return null;
  const limit = Math.min(Math.max(params.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const slice = items.slice(offset, offset + limit);
  const next = offset + slice.length;
  return { items: slice, nextCursor: next < items.length ? encodeCursor(next) : null, total: items.length };
}
