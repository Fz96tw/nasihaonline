"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useUser } from "@clerk/nextjs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { getCsrfToken } from "@/lib/csrf-client";
import { emailChangeConfirmSchema, newEmailSchema } from "@/lib/validation/email-change";

const startFormSchema = z.object({
  newEmail: newEmailSchema,
  currentPassword: z.string(),
});
type StartValues = z.input<typeof startFormSchema>;

const confirmFormSchema = emailChangeConfirmSchema.pick({ code: true });
type ConfirmValues = z.infer<typeof confirmFormSchema>;

async function post(body: Record<string, unknown>) {
  const csrfToken = await getCsrfToken();
  const res = await fetch("/api/me/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
    body: JSON.stringify(body),
  });
  const payload = (await res.json().catch(() => null)) as
    | { error?: string; field?: string; pendingEmail?: string; email?: string }
    | null;
  return { ok: res.ok, payload };
}

/**
 * Two steps: (1) new address + current password → we email a code to the
 * new address; (2) type the code → the switch happens (Clerk + our User
 * row) and a notice goes to the old address. `initialPendingEmail` resumes
 * at step 2 if the member reloads while a code is still valid.
 */
export function EmailChangeForm({
  currentEmail,
  initialPendingEmail,
}: {
  currentEmail: string;
  initialPendingEmail: string | null;
}) {
  const router = useRouter();
  const { user } = useUser();
  // Members who only use social sign-in have no password to confirm with.
  const hasPassword = user?.passwordEnabled ?? true;

  const [email, setEmail] = useState(currentEmail);
  const [pendingEmail, setPendingEmail] = useState<string | null>(initialPendingEmail);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const startForm = useForm<StartValues>({
    resolver: zodResolver(startFormSchema),
    defaultValues: { newEmail: "", currentPassword: "" },
    mode: "onTouched",
  });
  const confirmForm = useForm<ConfirmValues>({
    resolver: zodResolver(confirmFormSchema),
    defaultValues: { code: "" },
  });

  async function onStart(values: StartValues) {
    setSubmitError(null);
    setSuccess(null);
    if (hasPassword && !values.currentPassword) {
      startForm.setError("currentPassword", { type: "manual", message: "Enter your current password" });
      return;
    }
    try {
      const { ok, payload } = await post({
        action: "start",
        newEmail: values.newEmail,
        currentPassword: values.currentPassword || undefined,
      });
      if (!ok) {
        const message = payload?.error ?? "Something went wrong. Please try again.";
        if (payload?.field === "currentPassword" || payload?.field === "newEmail") {
          startForm.setError(payload.field, { type: "server", message });
        } else {
          setSubmitError(message);
        }
        return;
      }
      setPendingEmail(payload?.pendingEmail ?? values.newEmail.trim().toLowerCase());
      startForm.reset({ newEmail: "", currentPassword: "" });
      confirmForm.reset({ code: "" });
    } catch {
      setSubmitError("Something went wrong. Please try again.");
    }
  }

  async function onConfirm(values: ConfirmValues) {
    setSubmitError(null);
    try {
      const { ok, payload } = await post({ action: "confirm", code: values.code });
      if (!ok) {
        const message = payload?.error ?? "Something went wrong. Please try again.";
        // An expired/used-up code can't be retried — send them back to step 1.
        if (/start again/i.test(message)) {
          setPendingEmail(null);
          setSubmitError(message);
        } else {
          confirmForm.setError("code", { type: "server", message });
        }
        return;
      }
      const next = payload?.email ?? pendingEmail ?? email;
      setEmail(next);
      setPendingEmail(null);
      setSuccess(`Done — you now sign in with ${next}.`);
      // Re-load Clerk's copy so its session reflects the new primary address.
      await user?.reload().catch(() => undefined);
      router.refresh();
    } catch {
      setSubmitError("Something went wrong. Please try again.");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        Current sign-in email: <span className="font-medium">{email}</span>
      </p>

      {pendingEmail ? (
        <Form {...confirmForm}>
          <form onSubmit={confirmForm.handleSubmit(onConfirm)} className="flex flex-col gap-4" noValidate>
            <p className="text-sm text-muted-foreground">
              We sent a 6-digit code to <span className="font-medium text-foreground">{pendingEmail}</span>. It
              expires in 15 minutes. Check your spam folder if you don&apos;t see it.
            </p>
            <FormField
              control={confirmForm.control}
              name="code"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Verification code</FormLabel>
                  <FormControl>
                    <Input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      className="max-w-[10rem] tracking-[0.3em]"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {submitError && (
              <p className="text-sm text-destructive" role="alert">
                {submitError}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={confirmForm.formState.isSubmitting}>
                {confirmForm.formState.isSubmitting ? "Checking..." : "Confirm new email"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setPendingEmail(null);
                  setSubmitError(null);
                }}
              >
                Use a different email
              </Button>
            </div>
          </form>
        </Form>
      ) : (
        <Form {...startForm}>
          <form onSubmit={startForm.handleSubmit(onStart)} className="flex flex-col gap-4" noValidate>
            <FormField
              control={startForm.control}
              name="newEmail"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>New email address</FormLabel>
                  <FormControl>
                    <Input type="email" autoComplete="email" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {hasPassword && (
              <FormField
                control={startForm.control}
                name="currentPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Current password</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="current-password" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            {submitError && (
              <p className="text-sm text-destructive" role="alert">
                {submitError}
              </p>
            )}
            {success && (
              <p className="text-sm text-emerald-600" role="status">
                {success}
              </p>
            )}
            <Button type="submit" disabled={startForm.formState.isSubmitting} className="self-start">
              {startForm.formState.isSubmitting ? "Sending code..." : "Send verification code"}
            </Button>
          </form>
        </Form>
      )}
    </div>
  );
}
