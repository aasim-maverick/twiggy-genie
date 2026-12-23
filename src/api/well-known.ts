import { publicOrigin } from "@/mcp/http";
import { authorizationServerMetadata, protectedResourceMetadata } from "@/services/oauth";

/**
 * Discovery documents under /.well-known.
 *
 * An assistant that is given nothing but the address of /mcp starts here:
 *   1. /mcp answers 401 and points at the protected-resource document;
 *   2. that document names the authorization server (this same site);
 *   3. the authorization-server document lists every endpoint it needs.
 *
 * Both documents are public and the same for everyone, so any origin may read
 * them (browser-based clients do).
 */
const HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "Cache-Control": "public, max-age=300",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function handleWellKnown(request: Request): Response {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  const origin = publicOrigin(request);
  const path = new URL(request.url).pathname.replace(/\/+$/, "");

  // RFC 9728 puts the resource's path after the well-known name, and clients also try the bare name.
  const document =
    !origin || request.method !== "GET"
      ? null
      : path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp"
        ? protectedResourceMetadata(origin)
        : path === "/.well-known/oauth-authorization-server" || path === "/.well-known/oauth-authorization-server/mcp"
          ? authorizationServerMetadata(origin)
          : null;

  if (!document) {
    return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "No such well-known document." } }), {
      status: 404,
      headers: { ...HEADERS, "Cache-Control": "no-store" },
    });
  }
  return new Response(JSON.stringify(document), { status: 200, headers: HEADERS });
}
