"use client";

import type { UseFormReturn } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EventType } from "@/lib/generated/prisma/enums";
import { EVENT_TYPE_LABELS } from "@/lib/events";
import type { CreateEventValues } from "@/lib/validation/event";
import { HeroImageField } from "@/components/shared/hero-image-field";
import type { ExistingEvent } from "./shared";

/** "Basics" section of the event form: title, type, description, hero image. */
export function BasicsStep({
  form,
  existingEvent,
  heroImage,
  setHeroImage,
  removeHeroImage,
  setRemoveHeroImage,
}: {
  form: UseFormReturn<CreateEventValues>;
  existingEvent?: ExistingEvent;
  heroImage: File | null;
  setHeroImage: (file: File | null) => void;
  removeHeroImage: boolean;
  setRemoveHeroImage: (remove: boolean) => void;
}) {
  const isCaseDiscussion = form.watch("type") === EventType.case_discussion;

  return (
    <section className="flex flex-col gap-5">
      <h2 className="text-base font-semibold">Basics</h2>
      <FormField
        control={form.control}
        name="title"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Title</FormLabel>
            <FormControl>
              <Input placeholder="e.g. Cardiology Update 2026" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="subtitle"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Subtitle (optional)</FormLabel>
            <FormControl>
              <Input
                placeholder="e.g. A conversation with Dr. Amina Yusuf"
                value={field.value ?? ""}
                onChange={(e) => field.onChange(e.target.value.length > 0 ? e.target.value : null)}
              />
            </FormControl>
            <FormDescription>Shown under the title in a lighter style.</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="type"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Type</FormLabel>
            <Select value={field.value} onValueChange={field.onChange}>
              <FormControl>
                <SelectTrigger>
                  <SelectValue placeholder="Select a type" />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {Object.values(EventType).map((value) => (
                  <SelectItem key={value} value={value}>
                    {EVENT_TYPE_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="description"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Description (optional)</FormLabel>
            <FormControl>
              <Textarea
                rows={4}
                value={field.value ?? ""}
                onChange={(e) => field.onChange(e.target.value.length > 0 ? e.target.value : null)}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <HeroImageField
        id="hero-image"
        currentUrl={existingEvent?.heroImageUrl}
        file={heroImage}
        onFileChange={setHeroImage}
        removed={removeHeroImage}
        onRemovedChange={setRemoveHeroImage}
      />

      {isCaseDiscussion && (
        <FormField
          control={form.control}
          name="deidentificationConfirmed"
          render={({ field }) => (
            <FormItem className="flex flex-row items-start gap-2 space-y-0 rounded-md border border-destructive/30 bg-destructive/5 p-4">
              <FormControl>
                <Checkbox checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} />
              </FormControl>
              <div className="space-y-1">
                <FormLabel className="!mt-0">I confirm no identifiable patient information will be shared</FormLabel>
                <FormMessage />
              </div>
            </FormItem>
          )}
        />
      )}
    </section>
  );
}
