import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { config } from "@/config";
import type { TokenKind } from "@/db/schema";
import { authenticate, SESSION_TTL_MS } from "@/services/auth";
import { AppError, forbidden, unauthorized } from "@/services/errors";
import type { ApiEnv } from "./context";

/* -------------------------------------------------------------------------- */
/* Errors: one JSON shape for every failure                                    */
/* -------------------------------------------------------------------------- */

export interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

export function errorResponse(c: Context, err: unknown): Response {
  if (err instanceof AppError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message, details: err.details } };
    if (err.code === "RATE_LIMITED" && err.details?.retry_after_seconds) {
      c.header("Retry-After", String(err.details.retry_after_seconds));
    }
    return c.json(body, err.status as ContentfulStatusCode);
  }
  // Raised by the framework itself: malformed JSON (400), wrong Content-Type (415), and the like.
  if (err instanceof HTTPException) {
    const code = err.status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : err.status === 400 ? "BAD_REQUEST" : "HTTP_ERROR";
    const message =
      err.status === 415
        ? "Send the body as JSON with Content-Type: application/json."
        : err.status === 400
          ? "The request body is not valid JSON."
          : err.message || "Request failed.";
    return c.json({ error: { code, message } } satisfies ErrorBody, err.status);
  }
  // Unknown failure: log everything, reveal nothing.
  console.error("[api] unhandled error", err);
  return c.json(
    { error: { code: "INTERNAL_ERROR", message: "Something went wrong on our side." } } satisfies ErrorBody,
    500,
  );
}

/* -------------------------------------------------------------------------- */
/* Session cookie                                                              */
/* -------------------------------------------------------------------------- */

/**
 * In production the cookie uses the `__Host-` prefix: browsers then refuse it
 * unless it is Secure, has Path=/ and no Domain, so a sibling subdomain cannot
 * plant or overwrite it.
 */
export const sessionCookieName = () => (config.isProduction() ? "__Host-twiggy_session" : "twiggy_session");

export function setSessionCookie(c: Context, token: string) {
  setCookie(c, sessionCookieName(), token, {
    httpOnly: true, // JavaScript on the page cannot read it, so XSS cannot steal it
    secure: config.isProduction(),
    sameSite: "Lax", // not sent on cross-site POSTs
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, sessionCookieName(), { path: "/", secure: config.isProduction() });
}

/* -------------------------------------------------------------------------- */
/* Credentials                                                                 */
/* -------------------------------------------------------------------------- */

export function bearerToken(c: Context): string | null {
  const header = c.req.header("authorization");
  const m = header ? /^Bearer\s+(\S+)\s*$/i.exec(header) : null;
  return m ? m[1]! : null;
}

export const sessionToken = (c: Context): string | null => getCookie(c, sessionCookieName()) ?? null;

/** Best-effort client address for rate limiting. Hosting platforms set x-forwarded-for themselves. */
export function clientIp(c: Context): string {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || c.req.header("x-real-ip") || "unknown";
}

/**
 * Requires a signed-in caller.
 *
 * Two ways in, and they are not interchangeable:
 *  - `Authorization: Bearer <token>` accepts personal access and eval tokens;
 *  - the session cookie accepts session tokens only.
 * `kinds` narrows that further, e.g. token management is session-only so a
 * leaked access token cannot be used to mint more tokens.
 */
export function requireAuth(kinds: readonly TokenKind[] = ["session", "api", "eval"]): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const db = c.get("db");
    const now = c.get("now");

    const bearer = bearerToken(c);
    const auth = bearer
      ? await authenticate(
          db,
          bearer,
          kinds.filter((k) => k !== "session"),
          now,
        )
      : kinds.includes("session")
        ? await authenticate(db, sessionToken(c), ["session"], now)
        : null;

    if (!auth) throw unauthorized();
    c.set("auth", auth);
    await next();
  };
}

/**
 * Identifies the caller when credentials are present, and lets the request
 * through anonymously when they are not. For browsing the catalogue: signed-in
 * users get results filtered for their diet, visitors get everything.
 * `c.get("auth")` may be undefined behind this middleware.
 */
export const optionalAuth: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const db = c.get("db");
  const bearer = bearerToken(c);
  const auth = bearer
    ? await authenticate(db, bearer, ["api", "eval"], c.get("now"))
    : await authenticate(db, sessionToken(c), ["session"], c.get("now"));
  // A token that was sent but is not valid is an error, not an anonymous visit.
  if (bearer && !auth) throw unauthorized();
  if (auth) c.set("auth", auth);
  await next();
};

/**
 * CSRF defence for cookie-authenticated requests.
 *
 * A browser attaches cookies automatically, so a malicious page could try to
 * POST to our API with the victim's session. Three things stop that:
 *  1. SameSite=Lax keeps the cookie off cross-site POSTs;
 *  2. JSON bodies need a Content-Type that plain HTML forms cannot send;
 *  3. this check: when a browser tells us the Origin of a state-changing
 *     request, it must be our own.
 * Exempt: requests carrying a bearer token (they do not rely on cookies), the
 * public eval-token endpoint, and the three OAuth endpoints that apps call
 * (register, token, revoke). Those are open to any origin by design and never
 * read a cookie. The consent decision is NOT exempt: it is the one place where
 * a forged request would hand a stranger access.
 */
const PUBLIC_CROSS_ORIGIN_PATHS = /^\/api\/(?:eval\/|oauth\/(?:register|token|revoke)$)/;

export const sameOriginForCookies: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  const origin = c.req.header("origin");
  if (unsafe && origin && !bearerToken(c) && !PUBLIC_CROSS_ORIGIN_PATHS.test(c.req.path)) {
    const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? new URL(c.req.url).host;
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      /* malformed Origin is treated as foreign */
    }
    if (originHost !== host) throw forbidden("CROSS_ORIGIN_BLOCKED", "Cross-origin requests are not allowed here.");
  }
  await next();
};
