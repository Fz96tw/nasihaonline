"use client";

import type { UseFormReturn } from "react-hook-form";
import { Textarea } from "@/components/ui/textarea";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ReviewItemForEdit } from "@/lib/review";
import type { CreateReviewItemValues } from "@/lib/validation/review";
import { useState } from "react";
import { InviteePicker } from "@/components/members/invitee-picker";
import { SuggestedReviewers } from "@/components/review/item-form/suggested-reviewers";
import type { SuggestedReviewer } from "@/lib/review";

/** "Reviewers" section of the peer-review item form: who to ask for feedback (a fixed invite list or an open call) and the volunteer note. */
export function ReviewersStep({
  form,
  existingItem,
  currentUserId,
  skills,
  onEditSkills,
}: {
  form: UseFormReturn<CreateReviewItemValues>;
  existingItem?: ReviewItemForEdit;
  /** Current user's id — excludes them from the invitee picker's suggestions (create mode only). */
  currentUserId?: string;
  /** The Skill catalog, to name the expertise picked on Basics. */
  skills: { id: string; name: string }[];
  /** Jump to the Basics step, where reviewer expertise is chosen. */
  onEditSkills: () => void;
}) {
  const isInviteMode = form.watch("audienceMode") === "invite";
  const skillIds = form.watch("skillIds");
  const skillNames = skills.filter((skill) => skillIds.includes(skill.id)).map((skill) => skill.name);
  // Suggested reviewers the member invited — kept so their chips can show a name.
  const [addedSuggestions, setAddedSuggestions] = useState<SuggestedReviewer[]>([]);
  // Volunteer note only ever makes sense for an open call: at creation
  // that's the "Request Volunteers" toggle; once submitted, seekingReviewers
  // is fixed (this form doesn't expose changing it), so edit mode keys off
  // the existing item's own value instead.
  const showVolunteerNote = existingItem ? existingItem.seekingReviewers : !isInviteMode;

  return (
    <section className="flex flex-col gap-5">
      <h2 className="text-base font-semibold">Reviewers</h2>
      {!existingItem && (
        <FormField
          control={form.control}
          name="audienceMode"
          render={({ field }) => (
            <FormItem className="rounded-md border p-4">
              <FormLabel>Reviewers</FormLabel>
              <Select value={field.value} onValueChange={field.onChange}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value="invite">Select Reviewers</SelectItem>
                  <SelectItem value="volunteers">Request Volunteers</SelectItem>
                </SelectContent>
              </Select>
              <FormDescription>
                {isInviteMode
                  ? "Pick specific members you'd like feedback from."
                  : "Open a call to the whole community — anyone can offer to review, and you choose who to accept."}
              </FormDescription>
            </FormItem>
          )}
        />
      )}

      {!existingItem && isInviteMode && (
        <FormField
          control={form.control}
          name="invitedUserIds"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Reviewers</FormLabel>
              <FormControl>
                <InviteePicker
                  value={field.value}
                  onChange={field.onChange}
                  excludeUserId={currentUserId}
                  knownMembers={addedSuggestions}
                />
              </FormControl>
              <FormMessage />
              <SuggestedReviewers
                skillIds={skillIds}
                invitedUserIds={field.value}
                onEditSkills={onEditSkills}
                onAdd={(reviewer) => {
                  if (field.value.includes(reviewer.id)) return;
                  setAddedSuggestions((current) => [...current, reviewer]);
                  field.onChange([...field.value, reviewer.id]);
                }}
              />
            </FormItem>
          )}
        />
      )}

      {!existingItem && !isInviteMode && (
        <p className="text-sm text-muted-foreground">
          {skillNames.length > 0 ? (
            <>
              Members with {skillNames.join(", ")} on their profile will see your call marked as a match for their
              expertise.
            </>
          ) : (
            <>
              <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={onEditSkills}>
                Add the expertise you&apos;re looking for
              </button>{" "}
              so members who have it see your call marked as a match.
            </>
          )}
        </p>
      )}

      {showVolunteerNote && (
        <FormField
          control={form.control}
          name="volunteerNote"
          render={({ field }) => (
            <FormItem>
              <FormLabel>What kind of feedback are you looking for? (optional)</FormLabel>
              <FormControl>
                <Textarea
                  rows={2}
                  value={field.value ?? ""}
                  onChange={(e) => field.onChange(e.target.value.length > 0 ? e.target.value : null)}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </section>
  );
}
