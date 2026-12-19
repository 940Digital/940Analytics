import { createClient } from "@supabase/supabase-js";
import { contentTypeFor, isTextAsset, normalizeAssetPath } from "@/lib/review/snapshot";

export const dynamic = "force-dynamic";

/**
 * Stylesheets, images and fonts belonging to a snapshot. Stored on the review
 * rather than fetched from the live site, because the whole point is to review
 * a site before it is live. The ticket in the address is the permission: the
 * database hands it out only to someone allowed to see that review.
 */
export async function GET(
  _request: Request,
  props: { params: Promise<{ ticket: string; path: string[] }> }
) {
  const params = await props.params;
  if (!/^[0-9a-f]{64}$/.test(params.ticket)) return new Response("Not found.", { status: 404 });
  const assetPath = normalizeAssetPath(params.path);
  if (!assetPath) return new Response("Not found.", { status: 404 });

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false } }
  );
  const { data } = await supabase.rpc("rv_asset_by_ticket", {
    p_ticket: params.ticket,
    p_path: assetPath,
  });
  const asset = (data as { data: string; content_type: string | null; path: string }[] | null)?.[0];
  if (!asset) return new Response("Not found.", { status: 404 });

  const body = isTextAsset(asset.path)
    ? asset.data
    : new Uint8Array(Buffer.from(asset.data, "base64"));

  return new Response(body, {
    headers: {
      "Content-Type": asset.content_type || contentTypeFor(asset.path),
      "Cache-Control": "private, max-age=3600",
      /* the sandboxed preview has an opaque origin, so fonts need this */
      "Access-Control-Allow-Origin": "*",
      "Referrer-Policy": "no-referrer",
      /* A snapshot can carry .svg and .html, and both run script when opened
         directly. Assets are data: no script, nothing that can call home. */
      "Content-Security-Policy":
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; sandbox",
      "X-Content-Type-Options": "nosniff",
      /* an asset is never a page; nothing should frame it directly */
      "X-Frame-Options": "DENY",
    },
  });
}
