"use client";

import { useEffect } from "react";
import type { FieldValues, Path, PathValue, UseFormReturn } from "react-hook-form";
import { FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { TagPicker, type TagOption } from "@/components/tag-picker";
import { showHelpSkillsPicker } from "@/lib/help-skills";

type HelpSkillFields = { isHelpRequest?: boolean; skillIds?: string[] };

/**
 * Optional "Skills you need" picker for a help request (§4.19), shared by the
 * new-post and edit forms. Shown only while "I'm asking for help" is ticked;
 * unticking clears what was picked, since only a help request asks for skills.
 * Members with these skills see the request first on their Spotlight
 * "Can you help?" card.
 */
export function HelpSkillsField<T extends FieldValues & HelpSkillFields>({
  form,
  skills,
  isHelpRequest,
}: {
  form: UseFormReturn<T>;
  skills: TagOption[];
  isHelpRequest: boolean;
}) {
  const name = "skillIds" as Path<T>;
  const picked = (form.watch(name) as string[] | undefined) ?? [];

  useEffect(() => {
    if (!isHelpRequest && picked.length > 0) {
      form.setValue(name, [] as PathValue<T, Path<T>>, { shouldDirty: true });
    }
  }, [isHelpRequest, picked.length, form, name]);

  if (!showHelpSkillsPicker(isHelpRequest, skills.length)) return null;

  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>Skills you need (optional)</FormLabel>
          <TagPicker
            options={skills}
            value={(field.value as string[] | undefined) ?? []}
            onChange={field.onChange}
            triggerLabel="Add a skill…"
            searchPlaceholder="Search skills…"
            emptyText="No skill found."
          />
          <FormDescription>
            Name the specific expertise you&apos;re after. Members with these skills see your request first.
          </FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
