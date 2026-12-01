import type { Metadata } from "next";
import { GatedLink } from "@/components/gated-link";
import { JsonLd } from "@/components/json-ld";
import { buildBreadcrumbJsonLd } from "@/lib/json-ld";
import { isMcpEnabledSiteWide } from "@/lib/mcp/authenticate-server";
import { buildMetadata } from "@/lib/seo";
import { SITE_URL } from "@/lib/site";

export const metadata: Metadata = buildMetadata({
  title: "Use NASIHA with Your AI Assistant",
  description:
    "Connect Claude, ChatGPT or another AI assistant to your NASIHA account: what it can do, what it can see, how every action is confirmed, and how to disconnect it.",
  path: "/ai-assistants",
});

export const dynamic = "force-dynamic";

const BREADCRUMB_JSON_LD = buildBreadcrumbJsonLd([
  { name: "Home", path: "/" },
  { name: "AI Assistants", path: "/ai-assistants" },
]);

const MCP_URL = `${SITE_URL.replace(/\/+$/, "")}/mcp`;

const CAN_DO = [
  "Find members by expertise, community or availability, and read their Directory profiles.",
  "Search and read Knowledge Library resources, and save a draft for you to finish.",
  "List upcoming events and RSVP.",
  "Catch you up on what you missed: messages, announcements, events, discussions.",
  "Read and send Inbox messages, request meetings, and log contributions.",
  "Read and join forum discussions, comment on resources and events, and give peer review feedback.",
];

const STEPS = [
  {
    app: "Claude (claude.ai and desktop)",
    steps: [
      "Open Settings → Connectors and choose to add a custom connector.",
      `Paste the NASIHA server address: ${MCP_URL}`,
      "Click Connect. You'll be sent to the NASIHA sign-in page — sign in with your usual NASIHA account.",
      "Review what the assistant is asking for and approve. You're connected.",
    ],
  },
  {
    app: "ChatGPT",
    steps: [
      "Open Settings and find Connectors (on some plans this is under Apps or developer settings).",
      `Add a new connector / MCP server with the address ${MCP_URL} and OAuth sign-in.`,
      "Sign in to NASIHA when prompted and approve.",
    ],
  },
  {
    app: "Other assistants that support MCP",
    steps: [
      `Add a remote MCP server with the address ${MCP_URL}. NASIHA uses OAuth sign-in — no API keys or passwords to copy.`,
    ],
  },
];

export default async function AiAssistantsPage() {
  const enabled = await isMcpEnabledSiteWide();
  return (
    <main className="min-h-screen px-8 py-16">
      <JsonLd data={BREADCRUMB_JSON_LD} />
      <div className="mx-auto flex max-w-[760px] flex-col gap-10">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">Use NASIHA with your AI assistant</h1>
          <p className="mt-2 text-muted-foreground">
            Members can connect their own AI assistant to their NASIHA account. It works through MCP, the open standard
            Claude, ChatGPT and other assistants use to connect to services safely.
          </p>
          {!enabled && (
            <p className="mt-4 rounded-[10px] border border-warning/40 bg-warning/10 p-4 text-sm">
              AI assistant access isn&apos;t switched on yet. This page explains how it will work; connecting will start
              working once NASIHA announces it.
            </p>
          )}
        </div>

        <section className="flex flex-col gap-3">
          <p className="text-xs font-bold uppercase tracking-[.08em] text-primary">What it can do</p>
          <ul className="list-disc space-y-1.5 pl-5 leading-[1.7] text-muted-foreground">
            {CAN_DO.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>

        <section className="flex flex-col gap-1.5">
          <p className="text-xs font-bold uppercase tracking-[.08em] text-primary">Privacy</p>
          <h2 className="text-lg font-semibold">It sees exactly what you see — nothing more</h2>
          <p className="leading-[1.8] text-muted-foreground">
            Your assistant acts as you. It can only read what you can already see on NASIHA, through the same visibility
            rules: members who hide themselves from the Directory stay hidden, and restricted Library items, invited
            events and private threads stay limited to their audience. Other members&apos; assistants work the same way, so
            anything you share with members on NASIHA can be read by a member&apos;s assistant on their behalf. Email
            addresses, file downloads and meeting links never leave NASIHA. AI assistants are only available to approved
            members.
          </p>
        </section>

        <section className="flex flex-col gap-1.5">
          <p className="text-xs font-bold uppercase tracking-[.08em] text-primary">You stay in control</p>
          <h2 className="text-lg font-semibold">Nothing happens without your OK</h2>
          <p className="leading-[1.8] text-muted-foreground">
            Before your assistant sends a message, posts, RSVPs or saves anything, it shows you exactly what it&apos;s about
            to do and waits for you to agree. Some things always stay on the website: confirming Knowledge Hours,
            submitting Library items for review, and every admin decision. Never put identifiable patient or client
            details in anything you ask your assistant to write.
          </p>
        </section>

        <section className="flex flex-col gap-4">
          <p className="text-xs font-bold uppercase tracking-[.08em] text-primary">How to connect</p>
          {STEPS.map((block) => (
            <div key={block.app} className="flex flex-col gap-1.5">
              <h2 className="text-lg font-semibold">{block.app}</h2>
              <ol className="list-decimal space-y-1 pl-5 leading-[1.7] text-muted-foreground">
                {block.steps.map((step) => (
                  <li key={step} className="break-words">
                    {step}
                  </li>
                ))}
              </ol>
            </div>
          ))}
          <p className="text-sm text-muted-foreground">Menu names vary between app versions; look for &ldquo;connectors&rdquo; or &ldquo;MCP&rdquo;.</p>
        </section>

        <div className="rounded-[10px] border bg-primary/5 p-6">
          <p className="mb-2 font-bold text-primary">Disconnecting</p>
          <p className="leading-[1.7] text-muted-foreground">
            See and disconnect every assistant you&apos;ve connected in{" "}
            <GatedLink href="/settings?tab=apps" publicHref="/sign-in" className="underline underline-offset-2">
              Settings → AI Apps
            </GatedLink>
            . A disconnected assistant is refused on its very next request. You can also remove NASIHA from the
            assistant&apos;s own settings.
          </p>
        </div>
      </div>
    </main>
  );
}
