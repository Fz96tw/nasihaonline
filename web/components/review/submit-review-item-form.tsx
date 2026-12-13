"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Form } from "@/components/ui/form";
import { KnowledgeContentType, KnowledgeLevel } from "@/lib/generated/prisma/enums";
import type { ReviewCategoryOption, ReviewItemForEdit, ReviewTagOption } from "@/lib/review";
import type { TagOption } from "@/components/tag-picker";
import { createReviewItemSchema, editReviewItemFormSchema, type CreateReviewItemValues } from "@/lib/validation/review";
import { getCsrfToken } from "@/lib/csrf-client";
import { BasicsStep } from "@/components/review/item-form/basics-step";
import { MaterialStep } from "@/components/review/item-form/material-step";
import { ReviewersStep } from "@/components/review/item-form/reviewers-step";
import { ReviewStep } from "@/components/review/item-form/review-step";
import {
  REVIEW_ITEM_STEPS,
  REVIEW_STEP,
  SOURCE_REQUIRED_MESSAGE,
  stepForField,
  type ReviewFieldStepId,
  type ReviewStepId,
} from "@/components/review/item-form/steps";
import { useReviewStepStatuses } from "@/components/review/item-form/use-review-step-statuses";
import { WizardPanel, WizardShell, type WizardNavSource } from "@/components/shared/wizard/wizard-shell";

const DEFAULT_VALUES: CreateReviewItemValues = {
  title: "",
  description: "",
  contentType: "" as KnowledgeContentType,
  level: "" as KnowledgeLevel,
  categoryIds: [],
  tagIds: [],
  skillIds: [],
  youtubeUrl: null,
  externalUrl: null,
  deidentificationConfirmed: false,
  audienceMode: "invite",
  invitedUserIds: [],
  volunteerNote: null,
};

/**
 * "Submit an Item" form, posted from /review-feedback/new, and reused from
 * /review-feedback/[id]/edit when `existingItem` is supplied. Forked from
 * SubmitResourceForm (components/library/submit-resource-form.tsx) — same
 * field shape, minus licenseConsented (nothing here is published openly by
 * default) and with the public/restricted visibility split replaced by the
 * Select-Reviewers/Request-Volunteers audience-mode toggle (same
 * conditional-gate shape as the Forums new-thread form's Everyone/Invite-only
 * toggle). Editing can replace the file/link source the same way the
 * Library form's edit mode does (updateReviewItem swaps the attachment and
 * cleans up the old MinIO object) — only the hero image stays create-only,
 * shown read-only when editing.
 */
export function SubmitReviewItemForm({
  categories,
  communities,
  tags,
  skills,
  existingItem,
  currentUserId,
}: {
  categories: ReviewCategoryOption[];
  communities: { id: string; name: string }[];
  tags: ReviewTagOption[];
  /** The Skill catalog — expertise the submitter can ask reviewers to have. */
  skills: TagOption[];
  existingItem?: ReviewItemForEdit;
  /** Current user's id — excludes them from the invitee picker's suggestions (create mode only). */
  currentUserId?: string;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  // "Discard your changes?" prompt, shown only when Cancel is pressed with unsaved edits.
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sourceMode, setSourceMode] = useState<"file" | "link">(existingItem?.externalUrl ? "link" : "file");
  const [heroImage, setHeroImage] = useState<File | null>(null);
  // Edit only: the member clicked "Remove image" on the item's current hero image.
  const [removeHeroImage, setRemoveHeroImage] = useState(false);

  const form = useForm<CreateReviewItemValues>({
    resolver: zodResolver(existingItem ? editReviewItemFormSchema : createReviewItemSchema),
    defaultValues: existingItem
      ? {
          title: existingItem.title,
          description: existingItem.description,
          contentType: existingItem.contentType,
          level: existingItem.level,
          categoryIds: existingItem.categoryIds,
          tagIds: existingItem.tagIds,
          skillIds: existingItem.skillIds,
          youtubeUrl: existingItem.youtubeUrl,
          externalUrl: existingItem.externalUrl,
          deidentificationConfirmed: existingItem.deidentificationConfirmed,
          // Audience isn't editable from this form — reviewers are managed
          // separately via ManageReviewInvitees on the detail page.
          audienceMode: "invite",
          invitedUserIds: [],
          volunteerNote: existingItem.volunteerNote,
        }
      : DEFAULT_VALUES,
    mode: "onTouched",
  });

  const contentType = form.watch("contentType");
  const isRecordedLecture = contentType === KnowledgeContentType.recorded_lecture;
  const isCaseStudy = contentType === KnowledgeContentType.case_study;
  const audienceMode = form.watch("audienceMode");
  const isInviteMode = audienceMode === "invite";
  // Volunteer note only ever makes sense for an open call: at creation
  // that's the "Request Volunteers" toggle; once submitted, seekingReviewers
  // is fixed (this form doesn't expose changing it), so edit mode keys off
  // the existing item's own value instead.
  const showVolunteerNote = existingItem ? existingItem.seekingReviewers : !isInviteMode;

  // Warn before the tab is closed/reloaded with edits that haven't been saved.
  // RHF only tracks the form fields; the document and hero-image pickers are
  // plain state, so they're compared against "nothing chosen" separately.
  // leavingRef is set once a save succeeds and the page is about to navigate
  // away, so that navigation isn't second-guessed. In-app link clicks aren't
  // covered — the browser only exposes beforeunload. (No drafts here, so a
  // save always leaves the page — there's no "saved, stay" baseline to reset.)
  const leavingRef = useRef(false);
  const hasUnsavedChanges = form.formState.isDirty || file !== null || heroImage !== null || removeHeroImage;
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsavedChanges]);

  // Cancel leaves without saving: back through history when there is any (the
  // member may have arrived from the list, search or a notification), else to
  // the item's own page when editing, or the list when creating.
  function leaveWithoutSaving() {
    leavingRef.current = true;
    if (window.history.length > 1) {
      router.back();
    } else {
      router.push(existingItem ? `/review-feedback/${existingItem.id}` : "/review-feedback");
    }
  }

  function handleCancel() {
    if (hasUnsavedChanges) setDiscardPromptOpen(true);
    else leaveWithoutSaving();
  }

  // Wizard navigation. The step map shows every step and lets the member jump
  // to any of them at any time; "Next" only warns (it never blocks) about the
  // step being left. Audience is create-only, so Reviewers only exists when
  // creating, or when editing an open call (just its volunteer note).
  const showReviewersStep = !existingItem || existingItem.seekingReviewers;
  const hasSource =
    isRecordedLecture ||
    (sourceMode === "file" ? Boolean(file || existingItem?.attachment) : Boolean(form.watch("externalUrl")));
  const [activeStep, setActiveStep] = useState<ReviewStepId>("basics");
  const [visitedSteps, setVisitedSteps] = useState<ReadonlySet<ReviewStepId>>(() => new Set());
  const { statuses: stepStatuses, issuesByStep } = useReviewStepStatuses({
    form,
    isEditing: existingItem !== undefined,
    hasSource,
    visited: visitedSteps,
  });
  const fieldSteps = REVIEW_ITEM_STEPS.filter((step) => step.id !== "reviewers" || showReviewersStep);
  const wizardSteps = [...fieldSteps, REVIEW_STEP];

  // Errors set by hand ("Next") are never re-checked by RHF on a plain change —
  // mode "onTouched" only re-validates after a blur, which selects, checkboxes
  // and the pickers never fire. issuesByStep is recomputed from the live
  // values on every render, so drop any error whose field no longer fails.
  const formErrors = form.formState.errors;
  const failingFields = new Set(
    REVIEW_ITEM_STEPS.flatMap((step) => issuesByStep[step.id].map((issue) => issue.path.split(".")[0])),
  );
  useEffect(() => {
    for (const field of Object.keys(formErrors)) {
      if (!failingFields.has(field)) form.clearErrors(field as keyof CreateReviewItemValues);
    }
  });

  function handleStepSelect(id: string, source: WizardNavSource) {
    const leaving = activeStep;
    setVisitedSteps((prev) => new Set(prev).add(leaving).add(id as ReviewStepId));
    if (source === "next") {
      for (const issue of issuesByStep[leaving as ReviewFieldStepId] ?? []) {
        // "source" isn't a form field — it's shown by the Material step itself.
        if (issue.path !== "source") form.setError(issue.path as keyof CreateReviewItemValues, { message: issue.message });
      }
    }
    setActiveStep(id as ReviewStepId);
  }

  // A submit was rejected for fields the member may not be looking at (every
  // step but the active one is hidden) — bring them to the first step with a
  // problem. A rejected submit from Review stays put: Review already lists the
  // blocking steps with links.
  function onInvalid(errors: FieldErrors<CreateReviewItemValues>) {
    if (activeStep === "review") return;
    const failing = new Set(Object.keys(errors).map((field) => stepForField(field)));
    const target = fieldSteps.find((step) => failing.has(step.id));
    if (target) setActiveStep(target.id);
  }

  async function onSubmit(values: CreateReviewItemValues) {
    setSubmitting(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const formData = new FormData();
      formData.append("title", values.title);
      formData.append("description", values.description);
      formData.append("contentType", values.contentType);
      formData.append("level", values.level);
      values.categoryIds.forEach((categoryId) => formData.append("categoryIds", categoryId));
      values.tagIds.forEach((tagId) => formData.append("tagIds", tagId));
      values.skillIds.forEach((skillId) => formData.append("skillIds", skillId));
      if (isRecordedLecture && values.youtubeUrl) formData.append("youtubeUrl", values.youtubeUrl);
      if (!isRecordedLecture && sourceMode === "link" && values.externalUrl) {
        formData.append("externalUrl", values.externalUrl);
      }
      formData.append("deidentificationConfirmed", String(isCaseStudy && values.deidentificationConfirmed));
      if (!existingItem) {
        formData.append("audienceMode", values.audienceMode);
        formData.append("invitedUserIds", JSON.stringify(values.invitedUserIds));
      }
      if (showVolunteerNote && values.volunteerNote) formData.append("volunteerNote", values.volunteerNote);
      if (!isRecordedLecture && sourceMode === "file" && file) formData.append("file", file);
      if (heroImage) formData.append("heroImage", heroImage);
      else if (removeHeroImage) formData.append("removeHeroImage", "true");

      const res = await fetch(existingItem ? `/api/review-feedback/${existingItem.id}` : "/api/review-feedback", {
        method: existingItem ? "PATCH" : "POST",
        headers: { "x-csrf-token": csrfToken },
        body: formData,
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(
          typeof payload?.error === "string"
            ? payload.error
            : payload?.error
              ? JSON.stringify(payload.error)
              : "Something went wrong. Please try again.",
        );
      }
      // The save succeeded and the page is about to navigate away.
      leavingRef.current = true;
      if (existingItem) {
        // Replace (not push) so this edit page's history entry doesn't
        // linger for BackLink's router.back() on the details page to land
        // on — same rationale as WritePostForm/EditThreadForm.
        router.replace(`/review-feedback/${existingItem.id}?saved=1`);
      } else {
        router.push("/review-feedback");
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      // Once a save has succeeded and the page is navigating away, stay
      // disabled (showing "Saving…") until it actually leaves — otherwise the
      // button re-enables during the navigation and invites a second submit.
      if (!leavingRef.current) setSubmitting(false);
    }
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} className="flex flex-col gap-5" noValidate>
        <WizardShell
          steps={wizardSteps.map((step) => ({ ...step, status: stepStatuses[step.id] }))}
          activeId={activeStep}
          onSelect={handleStepSelect}
        >
          <WizardPanel id="basics">
            <BasicsStep form={form} categories={categories} communities={communities} tags={tags} skills={skills} />
          </WizardPanel>

          <WizardPanel id="material">
            <MaterialStep
              form={form}
              existingItem={existingItem}
              file={file}
              setFile={setFile}
              sourceMode={sourceMode}
              setSourceMode={setSourceMode}
              heroImage={heroImage}
              setHeroImage={setHeroImage}
              removeHeroImage={removeHeroImage}
              setRemoveHeroImage={setRemoveHeroImage}
              sourceError={!hasSource && visitedSteps.has("material") ? SOURCE_REQUIRED_MESSAGE : undefined}
            />
          </WizardPanel>

          {showReviewersStep && (
            <WizardPanel id="reviewers">
              <ReviewersStep form={form} existingItem={existingItem} currentUserId={currentUserId} skills={skills} onEditSkills={() => handleStepSelect("basics", "map")} />
            </WizardPanel>
          )}

          <WizardPanel id="review">
            <ReviewStep
              form={form}
              existingItem={existingItem}
              showReviewersStep={showReviewersStep}
              communities={communities}
              categories={categories}
              tags={tags}
              skills={skills}
              issuesByStep={issuesByStep}
              statuses={stepStatuses}
              file={file}
              sourceMode={sourceMode}
              heroImage={heroImage}
              removeHeroImage={removeHeroImage}
              onEdit={(id) => handleStepSelect(id, "map")}
            />
          </WizardPanel>
        </WizardShell>

        {error && <p className="text-sm text-destructive">{error}</p>}

        {/* A new item is submitted from the Review step only; an existing item's edit
          can be saved from any step, since every step starts out complete there. */}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="ghost" disabled={submitting} onClick={handleCancel}>
            Cancel
          </Button>
          {(activeStep === "review" || existingItem) && (
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : existingItem ? "Save Changes" : "Submit for Review"}
            </Button>
          )}
        </div>
      </form>

      <AlertDialog open={discardPromptOpen} onOpenChange={setDiscardPromptOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You have unsaved changes to this item. If you leave now they&apos;ll be lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={leaveWithoutSaving}>Discard changes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Form>
  );
}
