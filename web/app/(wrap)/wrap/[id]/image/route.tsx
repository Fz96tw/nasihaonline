import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { signInHref } from "@/lib/sign-in-link";
import { wrapImageModel } from "@/lib/wrap-slides";
import { resolveWrapView } from "@/lib/wrap-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The NASIHA logo as a data URL for the image (next/og needs the bytes, not a site path); read once. */
let logoDataUrl: Promise<string> | null = null;
function nasihaLogo(): Promise<string> {
  logoDataUrl ??= readFile(path.join(process.cwd(), "public", "images", "nasihalogo-cropped.png")).then(
    (bytes) => `data:image/png;base64,${bytes.toString("base64")}`,
  );
  return logoDataUrl;
}

/**
 * GET /wrap/[id]/image: the signed-in member's own summary card as a PNG,
 * the only way to share a wrap. It shows the wrap's title, the persona and
 * headline numbers only (wrapImageModel): no names and no content titles.
 * Signed out → sign-in; a wrap they can't see → 404. Private, never cached
 * by shared caches.
 */
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const user = await getSessionUser();
  const member = new URL(request.url).searchParams.get("member");
  const view = await resolveWrapView(user, params.id, member);

  if (view.kind === "signin") {
    const returnTo = `/wrap/${encodeURIComponent(params.id)}`;
    return NextResponse.redirect(new URL(signInHref(returnTo), request.url));
  }
  if (view.kind === "not_found") return new NextResponse("Not found", { status: 404 });
  if (view.kind === "not_ready") return new NextResponse("Not ready", { status: 503, headers: { "Retry-After": "60" } });

  const card = wrapImageModel(view.stats, view.wrap.title);
  const logo = await nasihaLogo();
  const image = new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          color: "white",
          background: "linear-gradient(135deg, #1e3a8a 0%, #4338ca 55%, #7c3aed 100%)",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            {/* The NASIHA logo in a white circle, as on the wrap card and slides. */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 112,
                height: 112,
                borderRadius: 56,
                background: "white",
                marginRight: 28,
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- next/og renders plain img elements */}
              <img src={logo} alt="NASIHA" width={64} height={72} />
            </div>
            <div style={{ fontSize: 36, opacity: 0.85 }}>{card.title}</div>
          </div>
          <div style={{ fontSize: 88, fontWeight: 800, marginTop: 40 }}>{card.persona}</div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap" }}>
          {card.numbers.map((n) => (
            <div key={n.label} style={{ display: "flex", flexDirection: "column", width: "50%", marginBottom: 40 }}>
              <div style={{ fontSize: 96, fontWeight: 800 }}>{n.value.toLocaleString("en-US")}</div>
              <div style={{ fontSize: 34, opacity: 0.85 }}>{n.label}</div>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 30, opacity: 0.8 }}>nasihaforyou.org</div>
      </div>
    ),
    { width: 1080, height: 1350 },
  );
  image.headers.set("Cache-Control", "private, no-store");
  image.headers.set("Content-Disposition", `attachment; filename="nasiha-wrap.png"`);
  return image;
}
