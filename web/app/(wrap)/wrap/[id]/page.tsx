import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { signInHref } from "@/lib/sign-in-link";
import { buildWrapSlides, wrapCloseHref } from "@/lib/wrap-slides";
import { resolveWrapView } from "@/lib/wrap-server";
import { WrapDeck } from "@/components/wrap/wrap-deck";

// Members only, never indexed: there is no public wrap URL.
export const metadata: Metadata = { title: "Your Nasiha Wrap", robots: { index: false, follow: false } };

/**
 * /wrap/[id]: the signed-in member's own wrap as full-screen story slides.
 * Signed out → sign-in; a wrap they can't see (draft, someone else's pilot,
 * withdrawn) → 404, the same as a wrap that doesn't exist. `?member=` lets an
 * admin view a member's slides from the admin preview; for anyone else it 404s.
 */
export default async function WrapPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { member?: string; from?: string };
}) {
  const user = await getSessionUser();
  const member = typeof searchParams.member === "string" ? searchParams.member : undefined;
  const view = await resolveWrapView(user, params.id, member);

  if (view.kind === "signin") {
    const returnTo = `/wrap/${encodeURIComponent(params.id)}${member ? `?member=${encodeURIComponent(member)}` : ""}`;
    redirect(signInHref(returnTo));
  }
  if (view.kind === "not_found") notFound();
  if (view.kind === "not_ready") {
    return (
      <main className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 p-8 text-center sm:min-h-0">
        <p className="text-sm uppercase tracking-widest text-white/60">{view.wrap.title}</p>
        <h1 className="text-3xl font-bold">Your wrap isn&apos;t ready yet</h1>
        <p className="max-w-sm text-white/80">We&apos;re still adding up your year. Please check back in a little while.</p>
        <Link href="/dashboard" className="mt-2 rounded-full bg-white px-5 py-2 font-medium text-slate-900">
          Back to NASIHA
        </Link>
      </main>
    );
  }

  const slides = buildWrapSlides(view.stats, {
    title: view.wrap.title,
    closingMessage: view.wrap.closingMessage,
    memberName: view.member.name,
    memberAvatarUrl: view.member.avatarUrl,
    avatars: view.avatars,
    community: view.community,
  });
  const imageHref = `/wrap/${view.wrap.id}/image${member ? `?member=${encodeURIComponent(member)}` : ""}`;

  // × goes back to where the wrap was opened (dashboard, What's New, All My Activity or the admin preview).
  const from = typeof searchParams.from === "string" ? searchParams.from : undefined;
  return <WrapDeck slides={slides} imageHref={imageHref} closeHref={wrapCloseHref(member ? "admin" : from, view.wrap.id)} />;
}
