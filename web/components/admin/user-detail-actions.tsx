"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Role, Tier } from "@/lib/generated/prisma/enums";
import { ROLE_LABELS } from "@/lib/validation/user-admin";
import { TIER_LABELS } from "@/lib/validation/application-review";
import { getCsrfToken } from "@/lib/csrf-client";

const NO_TIER = "none";

export function UserDetailActions({
  userId,
  role: initialRole,
  tier: initialTier,
  suspended,
  isSelf,
  email,
}: {
  userId: string;
  role: Role;
  tier: Tier | null;
  suspended: boolean;
  isSelf: boolean;
  email: string;
}) {
  const router = useRouter();
  const [role, setRole] = useState<Role>(initialRole);
  const [tier, setTier] = useState<Tier | typeof NO_TIER>(initialTier ?? NO_TIER);
  const [reason, setReason] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [pending, setPending] = useState<"save" | "suspend" | "reinstate" | "delete" | "email" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tierWillChange = tier !== (initialTier ?? NO_TIER);

  async function submit(body: Record<string, unknown>, kind: "save" | "suspend" | "reinstate" | "email") {
    setPending(kind);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Request failed");
      }
      if (kind === "save") setReason("");
      if (kind === "email") setNewEmail("");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setPending(null);
    }
  }

  function saveRoleTier() {
    void submit(
      {
        action: "update_role_tier",
        role,
        tier: tier === NO_TIER ? null : tier,
        reason: reason.trim() || undefined,
      },
      "save",
    );
  }

  function suspend() {
    if (!window.confirm("Suspend this user? They will immediately lose sign-in and member access.")) return;
    void submit({ action: "suspend" }, "suspend");
  }

  function changeEmail() {
    const next = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)) {
      setError("Enter a valid email address.");
      return;
    }
    if (
      !window.confirm(
        `Change this member's sign-in email from ${email} to ${next}?\n\nThey'll sign in with the new address from now on, the old one stops working, and a notice goes to the old address plus a confirmation to the new one. The new address isn't verified with a code — only do this if you're sure it's theirs.`,
      )
    ) {
      return;
    }
    void submit({ action: "change_email", newEmail: next }, "email");
  }

  function reinstate() {
    void submit({ action: "reinstate" }, "reinstate");
  }

  async function deleteUser() {
    if (
      !window.confirm(
        "Permanently delete this user? This removes their sign-in and cannot be undone. If they have contributions, hosted events, or authored content, those records are retained and the account is suspended instead.",
      )
    ) {
      return;
    }
    setPending("delete");
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken },
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(typeof payload?.error === "string" ? payload.error : "Request failed");
      }
      router.push("/admin/users");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col gap-6 sm:grid sm:grid-cols-2">
      <div className="flex flex-col gap-3 rounded-[10px] border p-4">
        <h3 className="text-sm font-semibold">Role &amp; Tier</h3>
        <Select value={role} onValueChange={(value) => setRole(value as Role)}>
          <SelectTrigger aria-label="Role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.values(Role).map((value) => (
              <SelectItem key={value} value={value}>
                {ROLE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={tier} onValueChange={(value) => setTier(value as Tier | typeof NO_TIER)}>
          <SelectTrigger aria-label="Tier">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_TIER}>No tier</SelectItem>
            {Object.values(Tier).map((value) => (
              <SelectItem key={value} value={value}>
                {TIER_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {tierWillChange && (
          <Input
            aria-label="Reason for tier change"
            placeholder="Reason for tier change (optional)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
          />
        )}
        <Button disabled={pending !== null} onClick={saveRoleTier}>
          {pending === "save" ? "Saving…" : "Save role & tier"}
        </Button>
      </div>

      <div className="flex flex-col gap-3 rounded-[10px] border p-4">
        <h3 className="text-sm font-semibold">Account status</h3>
        <p className="text-sm text-muted-foreground">
          {suspended
            ? "This account is suspended: blocked from sign-in and member routes. Their existing ledger entries and content remain unchanged."
            : "This account has normal sign-in and member access."}
        </p>
        {suspended ? (
          <Button disabled={pending !== null} onClick={reinstate}>
            {pending === "reinstate" ? "Reinstating…" : "Reinstate"}
          </Button>
        ) : (
          <Button
            variant="destructive"
            disabled={pending !== null || isSelf}
            title={isSelf ? "You cannot suspend your own account" : undefined}
            onClick={suspend}
          >
            {pending === "suspend" ? "Suspending…" : "Suspend"}
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-[10px] border p-4 sm:col-span-2">
        <h3 className="text-sm font-semibold">Sign-in email</h3>
        <p className="text-sm text-muted-foreground">
          Currently <span className="font-medium text-foreground">{email}</span>. Changing it here takes effect
          right away, without a verification code; the old address gets a notice and the new one a confirmation. Members can also change their own from Settings →
          Change Email, which does check the new address.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            type="email"
            aria-label="New sign-in email"
            placeholder="new.address@example.com"
            value={newEmail}
            onChange={(event) => setNewEmail(event.target.value)}
            maxLength={254}
            autoComplete="off"
          />
          <Button
            variant="outline"
            disabled={pending !== null || newEmail.trim() === ""}
            onClick={changeEmail}
            className="shrink-0"
          >
            {pending === "email" ? "Changing…" : "Change email"}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-[10px] border border-destructive/40 p-4 sm:col-span-2">
        <h3 className="text-sm font-semibold text-destructive">Danger zone</h3>
        <p className="text-sm text-muted-foreground">
          Permanently deletes this account and its sign-in. Contributions, hosted events, and authored
          content are never deleted here — if any exist, the account is suspended instead of removed.
        </p>
        <Button
          variant="destructive"
          className="self-start"
          disabled={pending !== null || isSelf}
          title={isSelf ? "You cannot delete your own account" : undefined}
          onClick={() => void deleteUser()}
        >
          {pending === "delete" ? "Deleting…" : "Delete user"}
        </Button>
      </div>

      {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
    </div>
  );
}
