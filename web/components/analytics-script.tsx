"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { RECORDING_TEMPLATE_PATH } from "@/lib/recording-template";

/**
 * Loads Umami, except on the recording template, which only LiveKit's
 * egress recorder ever opens: those loads aren't visits.
 */
export function AnalyticsScript({ src, websiteId }: { src: string; websiteId: string }) {
  const pathname = usePathname();
  if (pathname?.startsWith(RECORDING_TEMPLATE_PATH)) return null;
  return <Script src={src} data-website-id={websiteId} strategy="afterInteractive" />;
}
