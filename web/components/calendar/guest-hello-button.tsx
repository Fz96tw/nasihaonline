"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Check, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { getCsrfToken } from "@/lib/csrf-client";

// Mirrors GUEST_HELLO_MAX_LENGTH (lib/guest-hello-server.ts, server-only).
const MAX_LENGTH = 1000;

const formSchema = z.object({
  message: z.string().trim().min(1, "Write a short message").max(MAX_LENGTH, `Keep it under ${MAX_LENGTH} characters`),
});

type FormValues = z.infer<typeof formSchema>;

const DEFAULT_VALUES: FormValues = { message: "" };

/**
 * "Say hello" on a People you met here guest card: a short note NASIHA
 * emails to the guest, with Reply-To set to the member (see
 * sendGuestHelloEmail) — the dialog says so up front, since that's how the
 * guest's reply reaches them. One per member per guest; once sent the
 * button becomes a static "Hello sent".
 */
export function GuestHelloButton({
  eventId,
  occurrence,
  guestId,
  guestName,
  senderEmail,
  initiallySent,
}: {
  eventId: string;
  occurrence: string;
  guestId: string;
  guestName: string;
  senderEmail: string;
  initiallySent: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(initiallySent);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: DEFAULT_VALUES,
    mode: "onTouched",
  });

  if (sent && !open) {
    return (
      <span className="ml-auto inline-flex flex-shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <Check className="h-3.5 w-3.5" aria-hidden />
        Hello sent
      </span>
    );
  }

  async function onSubmit(values: FormValues) {
    setSubmitting(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/events/${eventId}/guest-hello/${guestId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ occurrence, message: values.message }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        if (res.status === 409) setSent(true);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong. Please try again.");
      }
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="ml-auto h-8 flex-shrink-0 gap-1.5 px-2.5 text-xs"
        onClick={() => setOpen(true)}
        aria-label={`Say hello to ${guestName}`}
      >
        <Mail className="h-3.5 w-3.5" aria-hidden />
        Say hello
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setError(null);
            form.reset(DEFAULT_VALUES);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Say hello to {guestName}</DialogTitle>
            <DialogDescription>
              NASIHA will email your note to {guestName}. So they can reply, they&apos;ll see your email
              address (<span className="font-medium text-foreground">{senderEmail}</span>), and you&apos;ll
              get a copy.
            </DialogDescription>
          </DialogHeader>

          {sent ? (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-muted-foreground">
                {error ?? `Sent! ${guestName}'s reply will come straight to your inbox.`}
              </p>
              <DialogFooter>
                <Button onClick={() => setOpen(false)}>Done</Button>
              </DialogFooter>
            </div>
          ) : (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-4" noValidate>
                <FormField
                  control={form.control}
                  name="message"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Your message</FormLabel>
                      <FormControl>
                        <Textarea
                          rows={5}
                          maxLength={MAX_LENGTH}
                          placeholder="Great to meet you at the session…"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {error && <p className="text-sm text-destructive">{error}</p>}

                <DialogFooter>
                  <Button type="submit" disabled={submitting}>
                    {submitting ? "Sending…" : "Send"}
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
