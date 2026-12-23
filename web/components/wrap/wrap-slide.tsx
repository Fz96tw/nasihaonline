"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { BookOpen, Download, PenLine, RotateCcw, Share2 } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { WrapLogo } from "@/components/wrap/wrap-logo";
import { useCountUp } from "@/lib/count-up";
import { TOPIC_CYCLE_MS, type WrapSlide, type WrapStat } from "@/lib/wrap-slides";

const EYEBROW = "text-sm font-medium uppercase tracking-widest text-white/70";
const BUTTON = "inline-flex items-center gap-2 rounded-full px-5 py-2.5 font-medium active:scale-95";

/** One slide's content. No hover styles: see WrapDeck. */
export function WrapSlideView({
  slide,
  reduced,
  imageHref,
  onRestart,
}: {
  slide: WrapSlide;
  reduced: boolean;
  imageHref: string;
  /** Back to the first slide (the deck stops on the last one rather than looping). */
  onRestart: () => void;
}) {
  switch (slide.kind) {
    case "cover":
      return (
        <div className="flex flex-col items-center gap-4 text-center">
          <Avatar
            name={slide.memberName}
            src={slide.memberAvatarUrl}
            size="xl"
            className="h-28 w-28 bg-white text-3xl text-indigo-900 shadow-xl ring-4 ring-white/80"
          />
          <p className={`flex items-center gap-2 ${EYEBROW}`}>
            <WrapLogo className="h-7 w-7 p-1.5" />
            {slide.title}
          </p>
          <h1 className="text-4xl font-extrabold leading-tight sm:text-5xl">Hi {slide.memberName.split(" ")[0]}</h1>
          <p className="text-lg text-white/85">Here&apos;s what your time on NASIHA added up to.</p>
        </div>
      );
    case "sessions":
      return <StatList eyebrow="Showing up" heading="You were in the room" stats={slide.stats} />;
    case "hours":
      return <StatList eyebrow="Knowledge Hours" heading="Time that counted" stats={slide.stats} />;
    case "shared":
      return <StatList eyebrow="What you shared" heading="You added to the conversation" stats={slide.stats} />;
    case "topics":
      return <Topics topics={slide.topics} reduced={reduced} />;
    case "people":
      return (
        <div className="flex flex-col gap-6">
          <div>
            <p className={EYEBROW}>Your people</p>
            <h2 className="mt-2 text-3xl font-bold">The members you spent time with</h2>
          </div>
          <ul className="flex flex-col gap-3">
            {slide.people.map((person) => (
              <li key={person.id}>
                <Link href={`/members/${person.id}`} className="flex items-center gap-3 rounded-2xl bg-white/10 p-3 active:bg-white/20">
                  <Avatar
                    name={person.name}
                    src={person.avatarUrl}
                    className="h-11 w-11 shrink-0 bg-white text-base text-indigo-900 ring-2 ring-white/70"
                  />
                  <span className="text-lg font-medium">{person.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      );
    case "summary":
      return (
        <div className="relative">
          {!reduced && <Celebration />}
          <div className="relative rounded-3xl bg-white p-6 text-slate-900 shadow-2xl">
            <p className="text-sm font-medium uppercase tracking-widest text-indigo-700">{slide.title}</p>
            <p className="mt-2 text-3xl font-extrabold">{slide.persona}</p>
            <p className="mt-1 text-sm text-slate-600">{slide.reason}</p>
            {slide.numbers.length > 0 ? (
              <dl className="mt-6 grid grid-cols-2 gap-4">
                {slide.numbers.map((n) => (
                  <div key={n.label}>
                    <dd className="text-3xl font-extrabold tabular-nums">
                      <StatNumber value={n.value} />
                    </dd>
                    <dt className="text-sm text-slate-600">{n.label}</dt>
                  </div>
                ))}
              </dl>
            ) : (
              !slide.getStarted && <p className="mt-4 text-slate-600">Every journey starts somewhere. We&apos;re glad you&apos;re here.</p>
            )}
            {slide.getStarted && (
              // Just Getting Started: somewhere to make that first contribution, right from the card.
              <div className="mt-6 flex flex-col gap-2">
                <Link href="/post/new" className={`${BUTTON} justify-center bg-indigo-600 text-white`}>
                  <PenLine className="h-4 w-4" /> Start a post
                </Link>
                <Link href="/library/new" className={`${BUTTON} justify-center border border-indigo-200 text-indigo-700`}>
                  <BookOpen className="h-4 w-4" /> Share in the Library
                </Link>
              </div>
            )}
          </div>
          {/* Just Getting Started: no image to download, there's nothing on it to share yet. */}
          {!slide.getStarted && (
            <div className="mt-6 flex justify-center">
              <a href={imageHref} download="nasiha-wrap.png" className={`${BUTTON} bg-white text-indigo-900`}>
                <Download className="h-4 w-4" /> Download image
              </a>
            </div>
          )}
        </div>
      );
    case "together":
      return (
        <div className="flex flex-col gap-6">
          <div>
            <p className={EYEBROW}>All of us</p>
            <h2 className="mt-2 text-3xl font-bold">Together, we…</h2>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-5">
            {slide.stats.map((s) => (
              <div key={s.label}>
                <dd className="text-4xl font-extrabold tabular-nums">
                  <StatNumber value={s.value} />
                </dd>
                <dt className="text-sm text-white/80">{s.label}</dt>
              </div>
            ))}
          </dl>
          {slide.topTopic && (
            <p className="text-lg text-white/90">
              The topic we came back to most: <span className="font-bold">{slide.topTopic}</span>
            </p>
          )}
        </div>
      );
    case "thanks":
      return (
        <div className="flex flex-col items-center gap-6 text-center">
          <WrapLogo className="h-14 w-14 p-3" />
          <p className={EYEBROW}>{slide.title}</p>
          <h2 className="-mt-3 text-3xl font-bold">Thank you</h2>
          <p className="whitespace-pre-line text-lg text-white/90">{slide.closingMessage}</p>
          {slide.shareable && <ShareButtons imageHref={imageHref} />}
          <button type="button" onClick={onRestart} className="inline-flex items-center gap-1.5 text-sm font-medium text-white/80 active:text-white">
            <RotateCcw className="h-4 w-4" /> Back to start
          </button>
        </div>
      );
  }
}

function StatList({ eyebrow, heading, stats }: { eyebrow: string; heading: string; stats: WrapStat[] }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className={EYEBROW}>{eyebrow}</p>
        <h2 className="mt-2 text-3xl font-bold">{heading}</h2>
      </div>
      <dl className="flex flex-col gap-5">
        {stats.map((s) => (
          <div key={s.label}>
            <dd className="text-5xl font-extrabold tabular-nums">
              <StatNumber value={s.value} />
            </dd>
            <dt className="text-base text-white/80">{s.label}</dt>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Whole numbers count up (instantly under reduced motion, via useCountUp); fractional hours show as they are. */
function StatNumber({ value }: { value: number }) {
  const counted = useCountUp(Number.isInteger(value) ? value : 0, 1200);
  return <>{Number.isInteger(value) ? counted.toLocaleString() : value.toLocaleString()}</>;
}

/** The member's top topics, cycling one word at a time; under reduced motion all of them, still. */
function Topics({ topics, reduced }: { topics: string[]; reduced: boolean }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (reduced || topics.length < 2) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % topics.length), TOPIC_CYCLE_MS);
    return () => clearInterval(timer);
  }, [reduced, topics.length]);

  return (
    <div className="flex flex-col gap-4 text-center">
      <p className={EYEBROW}>Your topics</p>
      <h2 className="text-2xl font-semibold">You kept coming back to</h2>
      {reduced ? (
        <ul className="flex flex-col gap-2 text-4xl font-extrabold">
          {topics.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      ) : (
        <div className="relative h-24 overflow-hidden">
          <AnimatePresence mode="wait">
            <motion.p
              key={topics[index]}
              data-testid="wrap-topic"
              className="text-4xl font-extrabold sm:text-5xl"
              initial={{ y: 40, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -40, opacity: 0 }}
              transition={{ duration: 0.35 }}
            >
              {topics[index]}
            </motion.p>
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}

/** A one-off burst of confetti dots when the summary card appears. */
function Celebration() {
  const colors = ["#f472b6", "#facc15", "#38bdf8", "#a78bfa", "#34d399"];
  return (
    <div className="pointer-events-none absolute inset-0 z-20" aria-hidden="true">
      {Array.from({ length: 18 }, (_, i) => {
        const angle = (i / 18) * Math.PI * 2;
        return (
          <motion.span
            key={i}
            className="absolute left-1/2 top-1/3 h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: colors[i % colors.length] }}
            initial={{ x: 0, y: 0, opacity: 1, scale: 0.6 }}
            animate={{ x: Math.cos(angle) * 160, y: Math.sin(angle) * 160, opacity: 0, scale: 1.2 }}
            transition={{ duration: 1.1, ease: "easeOut", delay: 0.15 }}
          />
        );
      })}
    </div>
  );
}

/**
 * Share the summary image itself through the device's share sheet (where the
 * browser can share files), or download it. A wrap has no public link to share.
 */
function ShareButtons({ imageHref }: { imageHref: string }) {
  const [canShare, setCanShare] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCanShare(typeof navigator !== "undefined" && typeof navigator.canShare === "function");
  }, []);

  async function share() {
    setError(null);
    try {
      const res = await fetch(imageHref);
      if (!res.ok) throw new Error();
      const file = new File([await res.blob()], "nasiha-wrap.png", { type: "image/png" });
      if (!navigator.canShare?.({ files: [file] })) {
        setCanShare(false);
        return;
      }
      await navigator.share({ files: [file], title: "My Nasiha Wrap" });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError("Couldn't share the image. You can download it instead.");
    }
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap justify-center gap-3">
        {canShare && (
          <button type="button" onClick={share} className={`${BUTTON} bg-white text-indigo-900`}>
            <Share2 className="h-4 w-4" /> Share image
          </button>
        )}
        <a href={imageHref} download="nasiha-wrap.png" className={`${BUTTON} bg-white/15 text-white`}>
          <Download className="h-4 w-4" /> Download image
        </a>
      </div>
      {error && (
        <p className="text-sm text-white/80" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
