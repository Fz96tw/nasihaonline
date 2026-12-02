/** @type {import('next').NextConfig} */
const nextConfig = {
  // Don't advertise the framework in an X-Powered-By header.
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Only stops *other* sites framing NASIHA; our outbound YouTube
          // iframes are unaffected.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          // Same-origin requests keep the full Referer, which middleware.ts's
          // isInternalNavigation relies on.
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Nasiha Conference (LiveKit) needs camera, mic and screen capture on
          // our own origin — never set these to (). Autoplay, fullscreen and
          // picture-in-picture are left at browser defaults on purpose so
          // YouTube embeds and meeting PiP keep working.
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), display-capture=(self), geolocation=()",
          },
        ],
      },
    ];
  },
  async redirects() {
    // "My people" is a pane of the Member Directory now; keep old bookmarks working.
    return [{ source: "/members/my-people", destination: "/members?pane=my-people", permanent: true }];
  },
  images: {
    // AVIF first (smaller than WebP at equivalent quality for photographic
    // content, which is most of what's in public/images/) with WebP as the
    // fallback for the handful of browsers that support one but not the
    // other; Next always keeps the original format available too for
    // anything neither format's client accepts.
    formats: ["image/avif", "image/webp"],
    // Matches the breakpoints already in use across the marketing pages'
    // Tailwind classes (sm/md/lg/xl) rather than Next's generic defaults,
    // so next/image doesn't generate sizes this app never actually
    // requests.
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048],
  },
  experimental: {
    // Next's client-side Router Cache reuses a cached RSC payload for a
    // previously-visited dynamic route for up to 30s by default (Next
    // 14.2), without re-invoking the page's Server Component — so a
    // cookie written via plain `document.cookie` (not Next's own
    // cookies().set() inside a Server Action/Route Handler, which *does*
    // auto-invalidate this cache) isn't reflected when navigating back to
    // that route within the window. Every page in this app is already
    // dynamically rendered (auth-gated, personalized), so there's no
    // meaningful static-caching benefit being traded away here.
    staleTimes: {
      dynamic: 0,
    },
  },
};

export default nextConfig;
