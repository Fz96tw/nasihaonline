/**
 * Nasiha Wrap's full-screen story slides (PRD §4.21): no site header or
 * sidebar, just the deck: full screen on phones, a centred card on wider screens. Access is checked by each page and route
 * (resolveWrapView); middleware also sends signed-out visitors to sign-in.
 */
export const dynamic = "force-dynamic";

export default function WrapLayout({ children }: { children: React.ReactNode }) {
  // Phones: the deck fills the screen. Wider screens: it sits in a centred,
  // phone-shaped card over a dark backdrop, so it isn't overwhelming on a monitor.
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-slate-950 text-white sm:bg-[radial-gradient(ellipse_at_center,_#1e1b4b_0%,_#020617_70%)] sm:p-6">
      {children}
    </div>
  );
}
