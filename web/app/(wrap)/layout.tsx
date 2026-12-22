/**
 * Nasiha Wrap's full-screen story slides (PRD §4.21): no site header or
 * sidebar, just the deck. Access is checked by each page and route
 * (resolveWrapView); middleware also sends signed-out visitors to sign-in.
 */
export const dynamic = "force-dynamic";

export default function WrapLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-[100dvh] bg-slate-950 text-white">{children}</div>;
}
