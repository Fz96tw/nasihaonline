import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDirectoryMembers, getDirectoryRecommendations } from "@/lib/members-server";
import { getMyPeople } from "@/lib/member-follows-server";
import { getAllSkills } from "@/lib/skills-server";
import { DirectoryFiltersBar } from "@/components/members/directory-filters-bar";
import { DirectoryView } from "@/components/members/directory-view";
import { ParallaxHeroImage } from "@/components/home/parallax-hero-image";
import { DirectoryLinkFilters } from "@/components/members/directory-link-filters";
import { InterestArea, OpenToTag } from "@/lib/generated/prisma/enums";

/** Comma-separated enum values from a query param, keeping only valid ones. */
function parseEnumList<T extends string>(value: string | undefined, allowed: Record<string, T>): T[] {
  if (!value) return [];
  const valid = new Set<string>(Object.values(allowed));
  return Array.from(new Set(value.split(",").map((part) => part.trim()))).filter((part): part is T => valid.has(part));
}

export const metadata: Metadata = {
  title: "Member Directory",
};

export default async function MembersPage({ searchParams }: { searchParams: { pane?: string; openTo?: string; interest?: string } }) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const [members, skills, recommendations, myPeople] = await Promise.all([
    getDirectoryMembers(),
    getAllSkills(),
    getDirectoryRecommendations(user.id),
    getMyPeople(user.id),
  ]);

  // ?openTo= and ?interest= pre-apply Directory filters (§4.19's Need help? /
  // Can help? links). Only when one is present, so a plain /members visit keeps
  // whatever filters the member last had.
  const linkOpenTo = parseEnumList(searchParams.openTo, OpenToTag);
  const linkInterests = parseEnumList(searchParams.interest, InterestArea);
  const hasLinkFilters = linkOpenTo.length > 0 || linkInterests.length > 0;

  return (
    <main className="min-h-screen">
      {hasLinkFilters && <DirectoryLinkFilters interestAreas={linkInterests} openTo={linkOpenTo} />}
      <section className="relative overflow-hidden px-8 py-16 text-center text-primary-foreground">
        <ParallaxHeroImage src="/images/members3.jpg" priority />
        <div className="absolute inset-0 -z-10 bg-[rgba(10,20,70,.4)]" />
        <div className="relative mx-auto max-w-[580px]">
          <h1 className="mb-3 text-[2.5rem] font-extrabold leading-[1.1] tracking-[-.02em] [text-shadow:0_2px_16px_rgba(0,10,40,.55)] md:text-[3.5rem]">Member Directory</h1>
          <p className="text-xl leading-[1.6] opacity-[.88] [text-shadow:0_1px_10px_rgba(0,10,40,.6)] md:text-2xl">
            Find fellow NASIHA members by expertise, title, or country.
          </p>
          <ol className="mt-6 grid gap-3 text-left text-base sm:grid-cols-3 [text-shadow:0_1px_10px_rgba(0,10,40,.6)]">
            {[
              ["Find someone", "Search or filter, then open their profile."],
              ["Send a message", "Say hello or ask a question. Replies land in your Messages."],
              ["Schedule a 1:1", "Both interested? Request a call at a time that works."],
            ].map(([title, body], i) => (
              <li key={title} className="rounded-lg bg-white/10 p-3 backdrop-blur-sm">
                <div className="font-bold">{i + 1}. {title}</div>
                <div className="text-sm opacity-90">{body}</div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto flex max-w-[1120px] flex-col gap-8 px-8 py-16">
        <DirectoryFiltersBar availableSkills={skills} />
        <DirectoryView
          initialMembers={members}
          recommendations={recommendations}
          myPeople={myPeople}
          initialPane={searchParams.pane}
          currentUserId={user.id}
        />
      </section>
    </main>
  );
}
