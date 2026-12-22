import { getCsrfToken } from "@/lib/csrf-client";

/** JSON request to an /api/admin/wraps route; throws with the server's message when it refuses. */
export async function wrapAdminRequest(url: string, method: "POST" | "PATCH", body: unknown): Promise<unknown> {
  const csrfToken = await getCsrfToken();
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
    body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof payload?.error === "string" ? payload.error : "Something went wrong. Please try again.";
    throw new Error(message);
  }
  return payload;
}
