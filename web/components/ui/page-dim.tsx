"use client";

import { createPortal } from "react-dom";
import { useHasMounted } from "@/lib/use-has-mounted";

/**
 * A light scrim over the whole page while a dropdown/popover is open, so the
 * open menu stands out. Portaled to <body> so it covers the sticky header and
 * isn't trapped inside a transformed ancestor (the What's New panes).
 *
 * z-50, so the dropdown it accompanies must sit above it (z-[60]).
 * pointer-events-none: it never takes a click or hover itself — outside
 * clicks still reach Radix's own dismiss logic, and hover-opened menus (the
 * events strip cards, the header nav menus) don't see a pointer-leave the
 * moment it appears.
 */
export function PageDim({ show }: { show: boolean }) {
  const hasMounted = useHasMounted();
  if (!hasMounted || !show) return null;
  return createPortal(
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 bg-black/20 duration-200 animate-in fade-in-0 motion-reduce:animate-none"
    />,
    document.body,
  );
}
