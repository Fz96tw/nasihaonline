"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getCsrfToken } from "@/lib/csrf-client";
import type { McpClientGrantView } from "@/lib/mcp/grants-server";

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function displayName(client: McpClientGrantView) {
  return client.clientName ?? "Unnamed AI app";
}

/**
 * Settings → Connected AI apps (NASIHA MCP Server, docs/mcp-design.md §7.3):
 * every AI assistant that has used the member's account through /mcp, with
 * Disconnect / Allow again. Disconnecting takes effect on the app's next call.
 */
export function ConnectedAppsSection({ initialClients }: { initialClients: McpClientGrantView[] }) {
  const [clients, setClients] = useState(initialClients);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function setRevoked(client: McpClientGrantView, revoked: boolean) {
    if (revoked && !window.confirm(`Disconnect ${displayName(client)}? It will lose access to your NASIHA account right away.`)) {
      return;
    }
    setPendingId(client.id);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/mcp/clients/${encodeURIComponent(client.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ revoked }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong.");
      }
      const { client: updated } = (await res.json()) as { client: McpClientGrantView };
      setClients((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setPendingId(null);
    }
  }

  if (clients.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        You haven&apos;t connected any AI assistants to your NASIHA account.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y rounded-md border">
        {clients.map((client) => (
          <li key={client.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{displayName(client)}</span>
                {client.revokedAt ? (
                  <Badge variant="neutral">Disconnected</Badge>
                ) : (
                  <Badge variant="success">Connected</Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                First used {formatDate(client.firstUsedAt)} · Last used {formatDate(client.lastUsedAt)}
                {client.revokedAt ? ` · Disconnected ${formatDate(client.revokedAt)}` : ""}
              </p>
              <p className="truncate text-xs text-muted-foreground" title={client.clientId}>
                Client ID: {client.clientId}
              </p>
            </div>
            <Button
              variant={client.revokedAt ? "outline" : "destructive"}
              size="sm"
              disabled={pendingId === client.id}
              onClick={() => setRevoked(client, !client.revokedAt)}
            >
              {client.revokedAt ? "Allow again" : "Disconnect"}
            </Button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
