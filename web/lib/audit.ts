export const ADMIN_ACTION_LABELS: Record<string, string> = {
  "application.approved": "Approved membership application",
  "application.rejected": "Rejected membership application",
  "conduct.warning": "Recorded a conduct warning",
  "conduct.suspension": "Recorded a conduct suspension",
  "conduct.removal": "Recorded a conduct removal",
  "privacy.fulfilled": "Fulfilled a privacy data request",
  "content.dismissed": "Dismissed a content flag",
  "content.removed": "Removed flagged content",
  "content.self_deleted": "Deleted their own library item",
  "content.deleted": "Deleted a library item",
  "content.self_unpublished": "Unpublished their own library item",
  "content.unpublished": "Unpublished a library item",
  "content.thread_self_deleted": "Deleted their own forum thread",
  "content.thread_deleted": "Deleted a forum thread",
  "contact_message.read": "Marked a contact message as read",
  "contact_message.replied": "Replied to a contact message",
  "ledger.confirmed": "Confirmed knowledge hours",
  "ledger.rejected": "Rejected knowledge hours",
  "ledger.adjusted": "Adjusted a member's ledger balance",
  "user.deleted": "Deleted a user account",
  "profile.updated": "Updated a member's profile",
  "profile.avatar_updated": "Updated a member's profile photo",
  "profile.avatar_removed": "Removed a member's profile photo",
  // NASIHA MCP Server (docs/mcp-design.md §7.3) — logged by the member
  // themselves, not an admin: first use of an AI app, and Settings changes.
  "mcp.client_connected": "Connected an AI assistant (first use)",
  "mcp.client_revoked": "Disconnected an AI assistant",
  "mcp.client_restored": "Allowed a disconnected AI assistant again",
  "mcp.admin_read": "Read admin data through an AI assistant",
  "mcp.enabled": "Turned on AI assistant (MCP) access",
  "mcp.disabled": "Turned off AI assistant (MCP) access",
};

export function formatAdminAction(action: string): string {
  return ADMIN_ACTION_LABELS[action] ?? action;
}

/** Where to link an Activity Log row's entity — most domains only have a queue/list page, not a per-item admin page. */
const ENTITY_HREF: Record<string, (entityId: string | null) => string> = {
  MembershipApplication: (id) => (id ? `/admin/applications/${id}` : "/admin/applications"),
  CodeOfConductViolation: () => "/admin/conduct",
  PrivacyDataRequest: () => "/admin/privacy-requests",
  ContactMessage: () => "/admin/contact-messages",
  Post: () => "/admin/content",
  PostComment: () => "/admin/content",
  KnowledgeItem: () => "/admin/content",
  ForumPost: () => "/admin/content",
  ForumThread: () => "/admin/content",
  // Only meaningful for a profile edit — "user.deleted" also uses entityType
  // "User" but by definition points at an account that no longer exists;
  // clicking through 404s in that one case rather than showing no link at all.
  User: (id) => (id ? `/admin/users/${id}` : "/admin/users"),
};

export function adminActionEntityHref(entityType: string, entityId: string | null): string | null {
  return ENTITY_HREF[entityType]?.(entityId) ?? null;
}

/** Client-safe shape for rendering an inline per-entity history list (e.g. on /admin/contact-messages). */
export type AdminActionLogEntryView = {
  id: string;
  action: string;
  createdAt: string;
  actor: { name: string | null; email: string };
  metadata: Record<string, unknown> | null;
};
