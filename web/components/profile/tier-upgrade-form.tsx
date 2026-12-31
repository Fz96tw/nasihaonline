"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getCsrfToken } from "@/lib/csrf-client";
import { TIER_LABELS } from "@/lib/validation/application-review";
import {
  UPGRADE_TARGET_TIERS,
  tierUpgradeRequestSchema,
  type TierUpgradeRequestValues,
} from "@/lib/validation/tier-upgrade";

/** /profile/upgrade — a Friend asks the Board to move them to a full tier. Prefilled from their profile. */
export function TierUpgradeForm({ defaultValues }: { defaultValues: TierUpgradeRequestValues }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<TierUpgradeRequestValues>({
    resolver: zodResolver(tierUpgradeRequestSchema),
    defaultValues,
  });

  async function onSubmit(values: TierUpgradeRequestValues) {
    setError(null);
    try {
      const res = await fetch("/api/me/tier-upgrade", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": await getCsrfToken() },
        body: JSON.stringify(values),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong. Please try again.");
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    }
  }

  const text = (name: "firstName" | "lastName" | "professionalTitle" | "linkedinUrl" | "countryRegion", label: string, placeholder?: string) => (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input placeholder={placeholder} {...field} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-5">
        <FormField
          control={form.control}
          name="requestedTier"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Tier you&apos;d like to move to</FormLabel>
              <Select onValueChange={field.onChange} value={field.value}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a tier" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {UPGRADE_TARGET_TIERS.map((tier) => (
                    <SelectItem key={tier} value={tier}>
                      {TIER_LABELS[tier]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid gap-5 sm:grid-cols-2">
          {text("firstName", "First name")}
          {text("lastName", "Last name")}
        </div>
        {text("professionalTitle", "Professional title / Occupation", "e.g. Cardiologist, Medical Student, Software Engineer")}
        {text("countryRegion", "Country / Region", "e.g. Pakistan, United Kingdom, Nigeria")}
        {text("linkedinUrl", "LinkedIn or website (optional)")}

        <FormField
          control={form.control}
          name="expertiseToShare"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Expertise you could share (optional)</FormLabel>
              <FormControl>
                <Textarea rows={3} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="whyJoin"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Why would you like to upgrade?</FormLabel>
              <FormControl>
                <Textarea rows={4} {...field} />
              </FormControl>
              <FormDescription>The Board reads this when reviewing your request.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />

        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={form.formState.isSubmitting} className="w-fit">
          {form.formState.isSubmitting ? "Sending…" : "Send upgrade request"}
        </Button>
      </form>
    </Form>
  );
}
