/** Client-safe pieces of the Friend → full-tier upgrade flow (server side: lib/tier-upgrade-server.ts). */

/** Where a Friend asks to upgrade. */
export const UPGRADE_PATH = "/profile/upgrade";

/** The soft prompt shown wherever a Friend is told they have no Inbox. */
export const FRIEND_UPGRADE_PROMPT = "Want to message members? You can apply for full membership any time.";
export const FRIEND_UPGRADE_LINK_LABEL = "Request an upgrade";
