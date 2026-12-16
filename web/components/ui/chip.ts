import { cn } from "@/lib/utils";

/**
 * The action button style shared by Spotlight rows and What's New feed rows: square with rounded corners (rounded-md, like the shadcn Button), sentence case,
 * medium weight (unlike the shadcn Button's bold, uppercase look). Apply it to a <button>, a <Link> or,
 * for a label inside a row that is itself a link, a <span>.
 *
 * - primary: the row's action, solid blue (so it never reads as one of the outlined interest/expertise pills).
 * - outline: an already-done state the member can still undo, e.g. "You're going", "Offer sent — Withdraw".
 * - live:    Join now on a live event, solid red.
 */
export type ChipTone = "primary" | "outline" | "live";

export function chipClassName(tone: ChipTone = "primary", className?: string): string {
  return cn(
    // h-7 (28px): the height of What's New's original compact RSVP button (Button size="xs").
    "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-sm font-medium transition-colors",
    "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
    tone === "primary" && "border-primary bg-primary text-primary-foreground [@media(hover:hover)]:hover:bg-primary/90",
    tone === "outline" && "border-primary/40 bg-background/50 text-primary [@media(hover:hover)]:hover:bg-primary/10",
    tone === "live" && "border-red-600 bg-red-600 text-white [@media(hover:hover)]:hover:bg-red-700",
    className,
  );
}
