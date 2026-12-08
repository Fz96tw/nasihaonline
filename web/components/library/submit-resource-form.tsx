"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
import { KnowledgeContentType, KnowledgeStatus, KnowledgeVisibility } from "@/lib/generated/prisma/enums";
import { type KnowledgeCategoryOption, type KnowledgeItemForEdit, type KnowledgeTagOption } from "@/lib/library";
import {
  createKnowledgeItemSchema,
  draftKnowledgeItemSchema,
  editKnowledgeItemSchema,
  type CreateKnowledgeItemValues,
} from "@/lib/validation/knowledge";
import { getCsrfToken } from "@/lib/csrf-client";
import { DeleteLibraryItemButton } from "@/components/library/delete-library-item-button";
import { BasicsStep } from "@/components/library/resource-form/basics-step";
import { ContentStep } from "@/components/library/resource-form/content-step";
import { AudienceStep } from "@/components/library/resource-form/audience-step";
import {
  RESOURCE_STEPS,
  REVIEW_STEP,
  stepForField,
  type ResourceFieldStepId,
  type ResourceStepId,
} from "@/components/library/resource-form/steps";
import { ReviewStep } from "@/components/library/resource-form/review-step";
import { useResourceStepStatuses } from "@/components/library/resource-form/use-resource-step-statuses";
import { WizardPanel, WizardShell, type WizardNavSource } from "@/components/shared/wizard/wizard-shell";

const DEFAULT_VALUES: CreateKnowledgeItemValues = {
  title: "",
  body: null,
  contentType: "" as KnowledgeContentType,
  level: null,
  communityIds: [],
  categoryIds: [],
  tagIds: [],
  youtubeUrl: null,
  externalUrl: null,
  deidentificationConfirmed: false,
  showTitleOverlay: false,
  licenseConsented: false,
  visibility: KnowledgeVisibility.public,
  invitedUserIds: [],
};

/**
 * "Submit Resource" form (§4.9), posted from /library/new, and reused from
 * /library/[id]/edit when `existingItem` is supplied. Keeps using
 * CreateKnowledgeItemValues as its RHF value type in every mode (rather than
 * a separate edit-mode type) — same simplification as WritePostForm. Every
 * content type shares one rich-text `body` field (TiptapEditor) right after
 * Title; the short `description` shown on cards/search is always derived
 * from it server-side (excerptFromHtml), never typed here. contentType then
 * drives the remaining source-specific field, mutually exclusive with body:
 * a YouTube URL input for recorded_lecture, a `sourceMode` toggle between a
 * file input and an `externalUrl` input for every other non-blog type
 * (mutually exclusive — toggling clears the other, with an edit able to
 * leave the existing attachment in place instead of replacing it), or
 * nothing extra for blog_post (its content is fully covered by body).
 * case_study additionally requires the de-identification checkbox,
 * re-affirmed on every edit rather than carried forward silently.
 *
 * Restricted Knowledge Library Submissions, Objective 03: `visibility` is a
 * 2-way choice (public / restricted), mirroring SubmitEventForm's audience
 * picker. While the item is new or still a draft (`isFirstSubmission`) the
 * Audience step works as at creation, with licenseConsented. Once submitted,
 * the step stays but only the visibility select is editable (both directions,
 * with a warning when it changes); invitees are only picked here when a
 * public item is switched to restricted — an already-restricted item's list
 * is managed from its detail page (ManageInvitees).
 *
 * Save as Draft initiative: the live RHF resolver is always the lenient
 * `draftKnowledgeItemSchema` (only title+contentType required) so neither
 * button is ever blocked by an incomplete form; "Submit for Review"/"Save
 * Changes" instead runs the real strict schema (createKnowledgeItemSchema/
 * editKnowledgeItemSchema) by hand inside onSubmit, mapping any failures
 * onto the form via setError. "Save Draft" skips that manual check
 * entirely and posts with `action: "draft"`.
 */
export function SubmitResourceForm({
  categories,
  communities,
  tags,
  existingItem,
  currentUserId,
  initialContentType,
}: {
  categories: KnowledgeCategoryOption[];
  communities: { id: string; name: string }[];
  tags: KnowledgeTagOption[];
  existingItem?: KnowledgeItemForEdit;
  /** Current user's id — excludes them from the invitee picker's suggestions (create mode only). */
  currentUserId?: string;
  /** Preselects the content-type dropdown in create mode (e.g. `?type=` on /library/new) — ignored when editing, since existingItem.contentType already wins. */
  initialContentType?: KnowledgeContentType;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageUploading, setImageUploading] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [sourceMode, setSourceMode] = useState<"file" | "link">(existingItem?.externalUrl ? "link" : "file");
  const [heroImage, setHeroImage] = useState<File | null>(null);
  // Edit only: the member clicked "Remove image" on the item's current hero image.
  const [removeHeroImage, setRemoveHeroImage] = useState(false);
  // Which button was actually clicked — read synchronously inside onSubmit
  // (a ref, not state, since RHF's handleSubmit fires in the same
  // click→submit cycle a state update wouldn't be visible in yet).
  // "preview" saves exactly like "draft", then opens the item's own page,
  // which renders a not-yet-live item as a preview for its contributor.
  const pendingActionRef = useRef<"draft" | "preview" | "submit">("submit");
  // "Save Draft" on an existing draft stays on this same page (no
  // navigation, so the SavedBanner-on-redirect convention every other save
  // in this app uses doesn't fire) — this is the only in-component
  // confirmation for that one case. Cleared on the next submit attempt.
  const [draftSaved, setDraftSaved] = useState(false);
  // "Discard your changes?" prompt, shown only when Cancel is pressed with unsaved edits.
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);

  // A draft's visibility/invitedUserIds/licenseConsented are genuinely
  // still being decided — this is its real first submission, deferred from
  // creation — so those fields behave exactly like brand-new-item mode
  // (rendered + required) for as long as the item stays a draft.
  const isFirstSubmission = !existingItem || existingItem.status === KnowledgeStatus.draft;
  // A once-live item taken back down (see unpublishKnowledgeItem): edited
  // like any submitted item (stored visibility/invitees kept), but saving
  // keeps it hidden — only "Submit for Review" sends it back to a Steward.
  const isUnpublished = existingItem?.status === KnowledgeStatus.unpublished;
  // Visibility the item was saved with — undefined for a first submission.
  const storedVisibility = existingItem && !isFirstSubmission ? existingItem.visibility : undefined;
  const strictSchema = useMemo(
    () => (storedVisibility === undefined ? createKnowledgeItemSchema : editKnowledgeItemSchema(storedVisibility)),
    [storedVisibility],
  );

  const form = useForm<CreateKnowledgeItemValues>({
    resolver: zodResolver(draftKnowledgeItemSchema),
    defaultValues: existingItem
      ? {
          title: existingItem.title,
          body: existingItem.body,
          contentType: existingItem.contentType,
          level: existingItem.level,
          communityIds: existingItem.communityIds,
          categoryIds: existingItem.categoryIds,
          tagIds: existingItem.tagIds,
          youtubeUrl: existingItem.youtubeUrl,
          externalUrl: existingItem.externalUrl,
          deidentificationConfirmed: existingItem.deidentificationConfirmed,
          showTitleOverlay: existingItem.showTitleOverlay,
          licenseConsented: isFirstSubmission ? false : true,
          // A submitted item starts from its stored visibility. A draft
          // starts from the new-item default, as before. invitedUserIds
          // always starts empty: it's only used for a draft's first
          // submission or a public → restricted switch, and
          // editKnowledgeItemSchema only requires it in that second case.
          visibility: storedVisibility ?? KnowledgeVisibility.public,
          invitedUserIds: [],
        }
      : initialContentType
        ? { ...DEFAULT_VALUES, contentType: initialContentType }
        : DEFAULT_VALUES,
    mode: "onTouched",
  });

  const contentType = form.watch("contentType");
  const isRecordedLecture = contentType === KnowledgeContentType.recorded_lecture;
  const isCaseStudy = contentType === KnowledgeContentType.case_study;
  const isBlogPost = contentType === KnowledgeContentType.blog_post;

  // Warn before the tab is closed/reloaded with edits that haven't been saved.
  // savedRef is the baseline for the state that lives outside RHF (the
  // document and hero-image pickers); it moves forward after a draft save that
  // stays on this page. leavingRef is set once a save succeeds and the page is
  // about to navigate away, so that navigation isn't second-guessed. In-app
  // link clicks aren't covered — the browser only exposes beforeunload.
  const savedRef = useRef<{ file: File | null; hero: File | null; removeHero: boolean }>({
    file: null,
    hero: null,
    removeHero: false,
  });
  const leavingRef = useRef(false);
  const hasUnsavedChanges =
    form.formState.isDirty ||
    file !== savedRef.current.file ||
    heroImage !== savedRef.current.hero ||
    removeHeroImage !== savedRef.current.removeHero;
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
  // contributor may have arrived from the Library, search or a notification),
  // else to the item's own page (a live item's detail page, or the preview of
  // a draft/pending/rejected one). Any saved draft is left as it is; deleting
  // one is the separate Delete button.
  function leaveWithoutSaving() {
    leavingRef.current = true;
    if (window.history.length > 1) {
      router.back();
    } else {
      router.push(existingItem ? `/library/${existingItem.id}` : "/library");
    }
  }

  function handleCancel() {
    if (hasUnsavedChanges) setDiscardPromptOpen(true);
    else leaveWithoutSaving();
  }

  // Wizard navigation. The step map shows every step and lets the contributor
  // jump to any of them at any time; "Next" only warns (it never blocks) about
  // the step being left, using the same strict schema Submit runs.
  const [activeStep, setActiveStep] = useState<ResourceStepId>("basics");
  const [visitedSteps, setVisitedSteps] = useState<ReadonlySet<ResourceStepId>>(() => new Set());
  const { statuses: stepStatuses, issuesByStep } = useResourceStepStatuses({
    form,
    strictSchema,
    isExisting: existingItem !== undefined,
    visited: visitedSteps,
  });
  const fieldSteps = RESOURCE_STEPS;
  const wizardSteps = [...fieldSteps, REVIEW_STEP];

  // Errors set by hand ("Next", or a rejected Submit) are never re-checked by
  // RHF on a plain change — mode "onTouched" only re-validates after a blur,
  // which selects, checkboxes and the pickers never fire. issuesByStep is
  // recomputed from the live values on every render, so drop any error whose
  // field no longer fails the strict schema.
  const formErrors = form.formState.errors;
  const failingFields = new Set(
    RESOURCE_STEPS.flatMap((step) => issuesByStep[step.id].map((issue) => issue.path.split(".")[0])),
  );
  useEffect(() => {
    for (const field of Object.keys(formErrors)) {
      if (!failingFields.has(field)) form.clearErrors(field as keyof CreateKnowledgeItemValues);
    }
  });

  function handleStepSelect(id: string, source: WizardNavSource) {
    const leaving = activeStep;
    setVisitedSteps((prev) => new Set(prev).add(leaving).add(id as ResourceStepId));
    if (source === "next") {
      for (const issue of issuesByStep[leaving as ResourceFieldStepId] ?? []) {
        form.setError(issue.path as keyof CreateKnowledgeItemValues, { message: issue.message });
      }
    }
    setActiveStep(id as ResourceStepId);
  }

  /**
   * A save was rejected for fields the contributor may not be looking at
   * (every step but the active one is hidden) — bring them to the first step
   * that has a problem. A failed Submit from Review stays put: Review already
   * lists the blocking steps with links.
   */
  function jumpToFirstProblemStep(fieldPaths: string[], { stayOnReview }: { stayOnReview: boolean }) {
    if (stayOnReview && activeStep === "review") return;
    const failing = new Set(fieldPaths.map((path) => stepForField(path.split(".")[0])));
    const target = fieldSteps.find((step) => failing.has(step.id));
    if (target) setActiveStep(target.id);
  }

  function onInvalid(errors: FieldErrors<CreateKnowledgeItemValues>) {
    jumpToFirstProblemStep(Object.keys(errors), { stayOnReview: false });
  }

  async function onSubmit(values: CreateKnowledgeItemValues) {
    const action = pendingActionRef.current;

    // The live RHF resolver (draftKnowledgeItemSchema) is deliberately
    // lenient so neither button is ever blocked mid-edit — "Submit for
    // Review"/"Save Changes" instead runs the real strict schema here, by
    // hand, only when that's the button that was actually clicked.
    // An unpublished item was complete when it went live, and the server
    // checks it strictly on every save, so check it here first too.
    if (action === "submit" || isUnpublished) {
      const result = strictSchema.safeParse(values);
      if (!result.success) {
        for (const issue of result.error.issues) {
          form.setError(issue.path.join(".") as keyof CreateKnowledgeItemValues, { message: issue.message });
        }
        jumpToFirstProblemStep(
          result.error.issues.map((issue) => issue.path.join(".")),
          { stayOnReview: true },
        );
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    setDraftSaved(false);
    try {
      const csrfToken = await getCsrfToken();
      const formData = new FormData();
      // "save" = keep an unpublished item hidden (strictly validated);
      // "draft" = a real draft's lenient save. Preview saves the same way.
      formData.append("action", action === "submit" ? "submit" : isUnpublished ? "save" : "draft");
      formData.append("title", values.title);
      if (values.body) formData.append("body", values.body);
      formData.append("contentType", values.contentType);
      if (values.level) formData.append("level", values.level);
      values.communityIds.forEach((communityId) => formData.append("communityIds", communityId));
      values.categoryIds.forEach((categoryId) => formData.append("categoryIds", categoryId));
      values.tagIds.forEach((tagId) => formData.append("tagIds", tagId));
      if (values.youtubeUrl) formData.append("youtubeUrl", values.youtubeUrl);
      const requiresAttachmentOrLink = !isRecordedLecture && !isBlogPost;
      if (requiresAttachmentOrLink && sourceMode === "link" && values.externalUrl) {
        formData.append("externalUrl", values.externalUrl);
      }
      formData.append("deidentificationConfirmed", String(isCaseStudy && values.deidentificationConfirmed));
      formData.append("showTitleOverlay", String(values.showTitleOverlay));
      if (isFirstSubmission) formData.append("licenseConsented", String(values.licenseConsented));
      formData.append("visibility", values.visibility);
      // Ignored by the server for a submitted item unless it's switching
      // public → restricted (see updateKnowledgeItem).
      formData.append("invitedUserIds", JSON.stringify(values.invitedUserIds));
      if (requiresAttachmentOrLink && sourceMode === "file" && file) formData.append("file", file);
      if (heroImage) formData.append("heroImage", heroImage);
      else if (removeHeroImage) formData.append("removeHeroImage", "true");

      const res = await fetch(existingItem ? `/api/library/${existingItem.id}` : "/api/library", {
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

      if (action === "preview") {
        const id = existingItem?.id ?? ((await res.json().catch(() => null)) as { id: string } | null)?.id;
        if (!id) throw new Error("Draft saved, but the preview couldn't be opened. Find it under My Submissions.");
        leavingRef.current = true;
        // A brand-new item replaces /library/new so Back doesn't land on an
        // empty create form; an existing draft keeps its edit page in history.
        if (existingItem) router.push(`/library/${id}?saved=1`);
        else router.replace(`/library/${id}?saved=1`);
        router.refresh();
        return;
      }

      if (action === "draft" && existingItem) {
        // Stays on this page, so what was just saved becomes the new "unchanged" baseline.
        savedRef.current = { file, hero: heroImage, removeHero: removeHeroImage };
        form.reset(form.getValues());
      } else {
        leavingRef.current = true;
      }

      if (action === "draft") {
        if (existingItem) {
          // Same page, no navigation — the SavedBanner-on-redirect
          // convention every other save here uses never fires, so this is
          // the only confirmation the save actually happened.
          setDraftSaved(true);
        } else {
          // Brand-new draft — the id only exists now, so this is the first
          // point a resumable edit URL is reachable from. Real navigation to
          // a fresh page, so the usual ?saved=1 + SavedBanner convention
          // applies there instead.
          const created = (await res.json().catch(() => null)) as { id: string } | null;
          if (created?.id) router.replace(`/library/${created.id}/edit?saved=1`);
          else leavingRef.current = false;
        }
        router.refresh();
        return;
      }

      if (existingItem) {
        // Every status lands on the item's own page: a live item's detail
        // page, or — for a draft's first submission / a rejected item's
        // resubmission, which flip to pending_review server-side (see
        // updateKnowledgeItem's nextStatus logic) — its contributor-only
        // preview with a "Pending review" banner.
        // Replace (not push) so this edit page's history entry doesn't
        // linger for BackLink's router.back() on the details page to land
        // on — same rationale as WritePostForm/EditThreadForm.
        router.replace(`/library/${existingItem.id}?saved=1`);
      } else {
        router.push("/library/mine");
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
            <BasicsStep form={form} communities={communities} categories={categories} tags={tags} />
          </WizardPanel>

          <WizardPanel id="content">
            <ContentStep
              form={form}
              existingItem={existingItem}
              setImageUploading={setImageUploading}
              file={file}
              setFile={setFile}
              sourceMode={sourceMode}
              setSourceMode={setSourceMode}
              heroImage={heroImage}
              setHeroImage={setHeroImage}
              removeHeroImage={removeHeroImage}
              setRemoveHeroImage={setRemoveHeroImage}
            />
          </WizardPanel>

          <WizardPanel id="audience">
            <AudienceStep
              form={form}
              currentUserId={existingItem?.contributorId ?? currentUserId}
              storedVisibility={storedVisibility}
              isPublished={
                existingItem?.status === KnowledgeStatus.published || existingItem?.status === KnowledgeStatus.flagged
              }
            />
          </WizardPanel>

          <WizardPanel id="review">
            <ReviewStep
              form={form}
              existingItem={existingItem}
              isFirstSubmission={isFirstSubmission}
              storedVisibility={storedVisibility}
              communities={communities}
              categories={categories}
              tags={tags}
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
        {draftSaved && <p className="text-sm text-success">{isUnpublished ? "Changes saved." : "Draft saved."}</p>}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="ghost" disabled={submitting} onClick={handleCancel}>
            Cancel
          </Button>
          {(isFirstSubmission || isUnpublished) && (
            <Button
              type="submit"
              variant="outline"
              disabled={submitting || imageUploading}
              onClick={() => {
                pendingActionRef.current = "draft";
              }}
            >
              {submitting && pendingActionRef.current === "draft"
                ? "Saving…"
                : isUnpublished
                  ? "Save Changes"
                  : "Save Draft"}
            </Button>
          )}
          {(isFirstSubmission || isUnpublished) && (
            <Button
              type="submit"
              variant="outline"
              disabled={submitting || imageUploading}
              onClick={() => {
                pendingActionRef.current = "preview";
              }}
            >
              {submitting && pendingActionRef.current === "preview" ? "Saving…" : "Save & Preview"}
            </Button>
          )}
          {/* A new item (or a draft) is submitted for review from the Review step
            only; an already-submitted item's edit can be saved from any step,
            since every step starts out complete there. */}
          {(activeStep === "review" || !isFirstSubmission) && (
            <Button
              type="submit"
              disabled={submitting || imageUploading}
              onClick={() => {
                pendingActionRef.current = "submit";
              }}
            >
              {submitting && pendingActionRef.current === "submit"
                ? "Saving…"
                : isFirstSubmission || isUnpublished
                  ? "Submit for Review"
                  : "Save Changes"}
            </Button>
          )}
          {existingItem?.status === KnowledgeStatus.draft && (
            <DeleteLibraryItemButton
              itemId={existingItem.id}
              title={existingItem.title}
              hasEarnedHours={false}
              redirectTo="/library/mine"
            />
          )}
        </div>
      </form>

      <AlertDialog open={discardPromptOpen} onOpenChange={setDiscardPromptOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You have unsaved changes to this resource. If you leave now they&apos;ll be lost.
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
