import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { buildFrameHtml, frameCsp, frameModeFrom, safeOriginFromRequest } from "@/lib/review/snapshot";
import { isUuid } from "@/lib/review/validation";

export const dynamic = "force-dynamic";

/**
 * Serves one snapshot page into a sandbox. The document gets an opaque origin,
 * so nothing in a snapshot can read the reader's login or touch the app; it
 * talks to the parent window by postMessage only. Row level security does the
 * access check: a reader without a grant simply gets no row back.
 */
export async function GET(
  request: Request,
  props: { params: Promise<{ id: string; pageId: string }> }
) {
  const params = await props.params;
  if (!isUuid(params.id) || !isUuid(params.pageId)) return new Response("Not found.", { status: 404 });
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return new Response("Sign in to view this review.", { status: 401 });

  const { data: page } = await supabase
    .from("rv_pages")
    .select("html, review_id")
    .eq("id", params.pageId)
    .eq("review_id", params.id)
    .maybeSingle();

  if (!page) return new Response("Not found.", { status: 404 });

  const mode = frameModeFrom(new URL(request.url).searchParams.get("mode"));

  /* The sandbox sends no cookies, so the page's files come through a ticket
     that only opens this one review and expires on its own. */
  const { data: ticket } = await supabase.rpc("rv_issue_asset_ticket", { p_review: params.id });
  if (!ticket) return new Response("Not found.", { status: 404 });

  /* Tickets are 64 hex characters; anything else never reaches the HTML. */
  if (typeof ticket !== "string" || !/^[0-9a-f]{64}$/.test(ticket)) {
    return new Response("Not found.", { status: 404 });
  }

  /* Validated, never the raw Host header: it lands in the CSP and the HTML. */
  const origin = safeOriginFromRequest(request);
  /* Notes mode runs nothing but the annotator, so its two scripts carry a
     fresh nonce and the CSP allows nothing else. */
  const nonce = mode === "notes" ? randomBytes(16).toString("base64") : undefined;

  const html = buildFrameHtml(page.html, {
    assetPath: `/rv-asset/${ticket}/`,
    mode,
    parentOrigin: origin,
    nonce,
  });

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      /* In preview the snapshot's own scripts run, so this header is the only
         thing standing between a look at the site and a real lead landing in
         the client's inbox. It matters just as much in notes mode, where a
         stray inline handler could still try to phone home. */
      "Content-Security-Policy": frameCsp(mode, origin, nonce),
      /* a snapshot is immutable for its lifetime, but it is also private */
      "Cache-Control": "private, no-store",
      "X-Frame-Options": "SAMEORIGIN",
      "Referrer-Policy": "no-referrer",
    },
  });
}
