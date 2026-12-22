
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";

const CSRF_COOKIE = "csrf_token";
const CSRF_HEADER = "x-csrf-token";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function isApiRoute(pathname: string) {
  return pathname.startsWith("/api");
}

function isWebhookRoute(pathname: string) {
  return pathname.startsWith("/api/webhooks");
}

function isProtectedApiRoute(pathname: string) {
  return (
    pathname.startsWith("/api/protected") ||
    pathname.startsWith("/api/admin") ||
    pathname.startsWith("/api/profile") ||
    pathname.startsWith("/api/members") ||
    pathname.startsWith("/api/cities") ||
    pathname.startsWith("/api/contributions") ||
    pathname.startsWith("/api/inbox") ||
    pathname.startsWith("/api/notifications") ||
    pathname.startsWith("/api/session-reminders") ||
    pathname.startsWith("/api/member-live-events") ||
    pathname.startsWith("/api/quick-recordings") ||
    pathname.startsWith("/api/mcp")
  );
}

function isProtectedPageRoute(pathname: string) {
  return (
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/admin") ||
    pathname.startsWith("/settings") ||
    pathname.startsWith("/profile") ||
    pathname.startsWith("/contributions") ||
    pathname.startsWith("/inbox") ||
    pathname.startsWith("/calendar") ||
    pathname.startsWith("/whats-new") ||
    pathname.startsWith("/welcome") ||
    pathname.startsWith("/wrap/")
  );
}

/**
 * Middleware-level auth is a coarse gate only (redirect/401 on no session).
 * The authoritative check — session + Nasiha role, via requireUser()/
 * requireRole() in lib/auth.ts — happens in each route handler and
 * protected page/layout. Relying on middleware alone was the shape of a
 * disclosed Clerk bypass (GHSA-vqx2-fgx2-5wq9); this two-layer setup is the
 * defense-in-depth pattern Clerk now recommends.
 */
/**
 * True when the request was navigated to from another page on this site
 * (logo click, in-app link, client-side nav/prefetch). Compares the Referer's
 * host against the host the request came in on — behind nginx-proxy-manager
 * that's X-Forwarded-Host/Host, not request.url's internal host. A missing
 * Referer (typed URL, bookmark, privacy-stripped) counts as external.
 */
function isInternalNavigation(request: NextRequest) {
  const referer = request.headers.get("referer");
  if (!referer) return false;
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!host) return false;
  try {
    return new URL(referer).host === host;
  } catch {
    return false;
  }
}

const withClerk = clerkMiddleware(async (auth, request) => {
  const { pathname } = request.nextUrl;

  // Signed-in members arriving at the landing page from outside the site
  // (typed URL, bookmark, search result) go straight to their feed. Links
  // to "/" from inside the site still show the landing page.
  if (pathname === "/" && request.method === "GET" && !isInternalNavigation(request)) {
    const { userId } = await auth();
    if (userId) {
      return NextResponse.redirect(new URL("/whats-new", request.url));
    }
  }

  if (isApiRoute(pathname) && !isWebhookRoute(pathname)) {
    if (!SAFE_METHODS.has(request.method)) {
      const cookieToken = request.cookies.get(CSRF_COOKIE)?.value;
      const headerToken = request.headers.get(CSRF_HEADER);

      if (!cookieToken || !headerToken || cookieToken !== headerToken) {
        return NextResponse.json(
          { error: "Invalid CSRF token" },
          { status: 403 },
        );
      }
    }
  }

  if (isProtectedApiRoute(pathname)) {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  // Signed-out visitors to the admin area get the site's plain 404, not a
  // sign-in prompt, so /admin doesn't advertise that it exists. Admins sign
  // in first (any sign-in link), then open /admin. Rewriting to a path no
  // route matches makes Next render its not-found page with a 404 status.
  // The page-level requireAdminPage (lib/admin-page.ts) does the same for
  // signed-in non-admins.
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.rewrite(new URL("/__not-found", request.url));
    }
  }

  if (isProtectedPageRoute(pathname)) {
    const { userId, redirectToSignIn } = await auth();
    if (!userId) {
      return redirectToSignIn({ returnBackUrl: request.url });
    }
  }

  const response = NextResponse.next();

  if (isApiRoute(pathname) && !isWebhookRoute(pathname)) {
    if (SAFE_METHODS.has(request.method) && !request.cookies.get(CSRF_COOKIE)) {
      response.cookies.set(CSRF_COOKIE, crypto.randomUUID(), {
        httpOnly: false,
        sameSite: "strict",
        path: "/",
      });
    }
  }

  return response;
});

// The uptime monitor and deploy-vps.sh poll /api/health. It must never go
// through Clerk: Clerk can answer a page-load-looking request (Accept:
// text/html, which UptimeRobot sends) with a 307 handshake redirect
// (reason "dev-browser-missing" on a development instance), which a monitor
// reads as "down". The route needs no session or CSRF cookie.
//
// The NASIHA MCP server (docs/mcp-design.md §8, rule 6) is the same: /mcp and
// the OAuth .well-known metadata it advertises are called by AI assistants
// with a Bearer token (or nothing), never a Clerk session cookie. Clerk must
// not answer them with a sign-in redirect; the routes return 401 themselves.
// /mcp sits outside /api, so the CSRF double-submit check doesn't apply.
function isMcpRoute(pathname: string) {
  return (
    pathname === "/mcp" ||
    pathname.startsWith("/.well-known/oauth-protected-resource") ||
    pathname === "/.well-known/oauth-authorization-server"
  );
}

export default function middleware(request: NextRequest, event: NextFetchEvent) {
  if (request.nextUrl.pathname === "/api/health") return NextResponse.next();
  if (isMcpRoute(request.nextUrl.pathname)) return NextResponse.next();
  // An MCP-only instance (docs/Nasiha_MCP_Runbook.md) serves nothing but the
  // routes above, so a misrouted request can't reach the rest of the app there.
  if (/^(1|true|yes)$/i.test(process.env.MCP_ONLY ?? "")) {
    return new NextResponse("Not Found", { status: 404 });
  }
  return withClerk(request, event);
}

export const config = {
  matcher: [
    "/((?!_next|.*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico)).*)",
    "/(api|trpc)(.*)",
  ],
};
