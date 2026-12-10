"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { CityPicker, type SelectedCity } from "@/components/profile/city-picker";
import { ProfilePhotoUpload } from "@/components/profile/profile-photo-upload";
import { TagPicker, type TagOption } from "@/components/tag-picker";
import { InterestArea, ApplicationAvailability } from "@/lib/generated/prisma/enums";
import { INTEREST_AREA_LABELS } from "@/lib/interest-areas";
import { AVAILABILITY_LABELS } from "@/lib/validation/application";
import { OPEN_TO_LABELS, OPEN_TO_OPTIONS } from "@/lib/open-to";
import {
  profileFormSchema,
  splitList,
  type ProfileFormValues,
} from "@/lib/validation/profile";
import { countryNameFor } from "@/lib/cities";
import { resolveCountry } from "@/lib/country-centroids";
import { getCsrfToken } from "@/lib/csrf-client";
import { isProfileComplete } from "@/lib/profile-completeness";

const INTEREST_AREA_OPTIONS: TagOption[] = Object.values(InterestArea).map((value) => ({
  id: value,
  name: INTEREST_AREA_LABELS[value],
}));

export function ProfileForm({
  email,
  avatarUrl,
  defaultValues,
  initialCity,
  availableSkills,
  isOnboarding,
  endpoint = "/api/profile",
  avatarEndpoint = "/api/profile/avatar",
}: {
  email: string;
  avatarUrl: string | null;
  defaultValues: ProfileFormValues;
  // The already-saved city, resolved server-side — the form values only carry
  // its id, and the picker needs a label + country to display and validate it.
  initialCity: SelectedCity | null;
  availableSkills: TagOption[];
  // True while this member is still subject to the first-sign-in onboarding
  // gate (User.requiresProfileOnboarding, §4.3) — only then does a save that
  // completes every required field redirect straight into the app instead
  // of just refreshing in place, since an already-onboarded member editing
  // their profile normally shouldn't be redirected away on save.
  isOnboarding: boolean;
  /** Overridden by the admin edit page (app/admin/users/[id]/profile/edit) to target a different member's profile instead of the caller's own. */
  endpoint?: string;
  avatarEndpoint?: string;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [city, setCity] = useState<SelectedCity | null>(initialCity);

  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileFormSchema),
    defaultValues,
    mode: "onTouched",
  });

  const countryRegion = form.watch("countryRegion");

  function selectCity(next: SelectedCity | null) {
    setCity(next);
    form.setValue("cityId", next?.id ?? null, { shouldDirty: true });
    // A member who picks a city before typing a country shouldn't have to
    // retype the country the city already implies.
    if (next && !form.getValues("countryRegion").trim()) {
      form.setValue("countryRegion", countryNameFor(next.iso2), { shouldDirty: true, shouldValidate: true });
    }
  }

  // Changing the country to a different (recognized) one invalidates the
  // picked city — the server rejects that mismatch, so drop it here instead.
  useEffect(() => {
    if (!city) return;
    const country = resolveCountry(countryRegion);
    if (country && country.iso2 !== city.iso2) {
      setCity(null);
      form.setValue("cityId", null, { shouldDirty: true });
    }
  }, [countryRegion, city, form]);

  async function onSubmit(values: ProfileFormValues) {
    setSubmitting(true);
    setError(null);
    setSaved(false);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({
          name: values.name,
          bio: values.bio,
          countryRegion: values.countryRegion,
          cityId: values.cityId,
          titleSpecialty: values.titleSpecialty,
          careerStage: values.careerStage,
          linkedinUrl: values.linkedinUrl,
          skillIds: values.skillIds,
          expertiseAreas: splitList(values.expertiseAreas),
          learningTopics: values.learningTopics,
          interestAreas: values.interestAreas,
          availability: values.availability,
          openTo: values.openTo,
          listInDirectory: values.listInDirectory,
          showSpecialtyLocation: values.showSpecialtyLocation,
        }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(
          typeof payload?.error === "string" ? payload.error : "Something went wrong. Please try again.",
        );
      }
      const { profile } = await res.json();
      if (isOnboarding && isProfileComplete(profile)) {
        router.push("/whats-new");
        return;
      }
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-8" noValidate>
        <ProfilePhotoUpload name={form.watch("name") || "?"} avatarUrl={avatarUrl} endpoint={avatarEndpoint} />

        <p className="text-sm text-muted-foreground">
          Fields marked with <span className="text-destructive">*</span> are required to
          complete your profile.
        </p>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
            <div>
              <h2 className="font-bold">Personal Information</h2>
            </div>

            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Full Name</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormItem>
              <FormLabel>Email</FormLabel>
              <FormControl>
                <Input value={email} disabled readOnly />
              </FormControl>
              <FormDescription>Synced from your account — cannot be edited here.</FormDescription>
            </FormItem>

            <FormField
              control={form.control}
              name="countryRegion"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Country / Region <span className="text-destructive">*</span>
                    <span className="sr-only"> (required)</span>
                  </FormLabel>
                  <FormControl>
                    <Input placeholder="e.g. Pakistan, United Kingdom, Nigeria" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormItem>
              <FormLabel>City</FormLabel>
              <CityPicker value={city} country={countryRegion} onChange={selectCity} />
              <FormDescription>
                Optional. Places you on the Member Directory map — shown only if you share your location
                below.
              </FormDescription>
            </FormItem>

            <FormField
              control={form.control}
              name="bio"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Bio</FormLabel>
                  <FormControl>
                    <Textarea rows={5} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </section>

          <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
            <div>
              <h2 className="font-bold">Professional Information</h2>
            </div>

            <FormField
              control={form.control}
              name="titleSpecialty"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Title / Occupation <span className="text-destructive">*</span>
                    <span className="sr-only"> (required)</span>
                  </FormLabel>
                  <FormControl>
                    <Input placeholder="e.g. Cardiologist, Medical Student" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="careerStage"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Career Stage <span className="text-destructive">*</span>
                    <span className="sr-only"> (required)</span>
                  </FormLabel>
                  <FormControl>
                    <Input placeholder="e.g. Practicing physician, Resident / Fellow" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="linkedinUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>LinkedIn (or other public profile link)</FormLabel>
                  <FormControl>
                    <Input placeholder="https://www.linkedin.com/in/your-name" {...field} />
                  </FormControl>
                  <FormDescription>Shown on your public profile page.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="skillIds"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Areas of Expertise <span className="text-destructive">*</span>
                    <span className="sr-only"> (required)</span>
                  </FormLabel>
                  <FormControl>
                    <TagPicker options={availableSkills} value={field.value} onChange={field.onChange} triggerLabel="Add a skill…" searchPlaceholder="Search skills…" emptyText="No skill found." />
                  </FormControl>
                  <FormDescription>
                    Required unless you list something under Other Expertise below.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="expertiseAreas"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Other Expertise (not listed above)</FormLabel>
                  <FormControl>
                    <Textarea rows={2} placeholder="e.g. Regional dialect proficiency, niche subspecialty" {...field} />
                  </FormControl>
                  <FormDescription>
                    Separate with commas. Also counts toward the required Areas of Expertise
                    if you haven&apos;t added any skills above.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="learningTopics"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Topics I Want to Learn <span className="text-destructive">*</span>
                    <span className="sr-only"> (required)</span>
                  </FormLabel>
                  <FormControl>
                    <Textarea rows={3} placeholder="e.g. Oncology, palliative care, healthcare leadership…" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="interestAreas"
              render={({ field }) => (
                // Anchor for /profile#interest-areas (Your Nasiha's "Add your interests", §4.19).
                <FormItem id="interest-areas" className="scroll-mt-24">
                  <FormLabel>Interest Areas</FormLabel>
                  <FormControl>
                    <TagPicker
                      options={INTEREST_AREA_OPTIONS}
                      value={field.value}
                      onChange={field.onChange}
                      triggerLabel="Add an interest area…"
                      searchPlaceholder="Search interest areas…"
                      emptyText="No interest area found."
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="availability"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Availability <span className="text-destructive">*</span>
                    <span className="sr-only"> (required)</span>
                  </FormLabel>
                  <FormDescription>How can you participate? Select all that apply.</FormDescription>
                  <div className="flex flex-col gap-2">
                    {Object.values(ApplicationAvailability).map((value) => (
                      <label key={value} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={field.value.includes(value)}
                          onCheckedChange={(checked) =>
                            field.onChange(
                              checked
                                ? [...field.value, value]
                                : field.value.filter((v) => v !== value)
                            )
                          }
                        />
                        {AVAILABILITY_LABELS[value]}
                      </label>
                    ))}
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="openTo"
              render={({ field }) => (
                // Anchor for /profile#open-to (Your Nasiha's "Let members know you can help", §4.19).
                <FormItem id="open-to" className="scroll-mt-24">
                  <FormLabel>Open to</FormLabel>
                  <FormDescription>
                    Let other members know why they might reach out to you. Shown on your profile and
                    searchable in the Member Directory. Optional.
                  </FormDescription>
                  <div className="flex flex-col gap-2">
                    {OPEN_TO_OPTIONS.map((value) => (
                      <label key={value} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={field.value.includes(value)}
                          onCheckedChange={(checked) =>
                            field.onChange(
                              checked
                                ? [...field.value, value]
                                : field.value.filter((v) => v !== value)
                            )
                          }
                        />
                        {OPEN_TO_LABELS[value]}
                      </label>
                    ))}
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
          </section>
        </div>

        <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
          <div>
            <h2 className="font-bold">Directory Visibility</h2>
            <p className="text-sm text-muted-foreground">
              Controls how you appear in the Member Directory.
            </p>
          </div>

          <FormField
            control={form.control}
            name="listInDirectory"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center justify-between gap-4">
                <div>
                  <FormLabel>List me in Member Directory</FormLabel>
                  <FormDescription>
                    Turn this off to be excluded from the Directory entirely.
                  </FormDescription>
                </div>
                <FormControl>
                  <Switch checked={field.value} onCheckedChange={field.onChange} />
                </FormControl>
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="showSpecialtyLocation"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center justify-between gap-4">
                <div>
                  <FormLabel>Show my occupation and location</FormLabel>
                  <FormDescription>
                    When off, your title/occupation, city and country/region are hidden from
                    your Directory card and the Directory map.
                  </FormDescription>
                </div>
                <FormControl>
                  <Switch checked={field.value} onCheckedChange={field.onChange} />
                </FormControl>
              </FormItem>
            )}
          />
        </section>

        {error && <p className="text-sm text-destructive">{error}</p>}
        {saved && !error && <p className="text-sm text-success">Profile saved.</p>}

        <div>
          <Button type="submit" disabled={submitting}>
            {submitting ? "Saving…" : "Save Profile"}
          </Button>
        </div>
      </form>
    </Form>
  );
}
