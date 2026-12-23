import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lt, notExists, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  oauthClients,
  oauthCodes,
  oauthGrants,
  oauthTokens,
  users,
  type OAuthClientRow,
  type UserRow,
} from "@/db/schema";
import { notFound } from "./errors";
import { newId } from "./ids";
import { isClientDocumentUrl, type ClientDocumentFetcher } from "./security/client-document";
import { hashToken } from "./security/tokens";

/**
 * OAuth 2.1 for the MCP endpoint.
 *
 * What it is for: an assistant (Claude, ChatGPT, Cursor...) is given only the
 * address of /mcp. It discovers this authorization server, introduces itself,
 * sends the user here to sign in and approve, and receives tokens. The user
 * never copies a secret anywhere.
 *
 * What it issues: an access token (one hour) that works at /mcp and nowhere
 * else, and a refresh token that is replaced every time it is used.
 *
 * What it does not change: personal access tokens and eval tokens keep working
 * exactly as before. They live in another table and are checked by other code.
 */

export const OAUTH_SCOPE = "twiggy:order";
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_MS = 60 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 2 * 60 * 1000;
/** A refresh token used twice within this window is two requests racing, not a thief. */
const REFRESH_RACE_MS = 30 * 1000;
const DOCUMENT_FRESH_MS = 60 * 60 * 1000;
const LAST_USED_GRANULARITY_MS = 5 * 60 * 1000;
const MAX_REDIRECT_URIS = 10;

export const ACCESS_PREFIX = "twg_oat_";
const REFRESH_PREFIX = "twg_ort_";
const CODE_PREFIX = "twg_oac_";
const CLIENT_PREFIX = "twc_";
const SECRET_PREFIX = "twg_ocs_";

const AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;

/** A failure worded the way the OAuth specifications word them: a short code and a sentence. */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
    this.name = "OAuthError";
  }
}

const secret = (prefix: string, bytes = 32) => prefix + randomBytes(bytes).toString("base64url");

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/* -------------------------------------------------------------------------- */
/* Discovery documents                                                         */
/* -------------------------------------------------------------------------- */

/** The address tokens are issued for. A token is only ever accepted there. */
export const resourceOf = (origin: string) => `${origin}/mcp`;

/** RFC 9728: "this resource is protected, and here is who issues tokens for it". */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: resourceOf(origin),
    authorization_servers: [origin],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Twiggy food ordering",
    resource_documentation: `${origin}/connect`,
  };
}

/** RFC 8414: where to register, where to send the user, where to get tokens, and what is supported. */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [...AUTH_METHODS],
    revocation_endpoint_auth_methods_supported: [...AUTH_METHODS],
    scopes_supported: [OAUTH_SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/connect`,
  };
}

/* -------------------------------------------------------------------------- */
/* Redirect addresses                                                          */
/* -------------------------------------------------------------------------- */

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Schemes a browser would execute or open locally instead of handing to an app. */
const FORBIDDEN_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "filesystem:",
  "view-source:",
  "ws:",
  "wss:",
  "ftp:",
  "mailto:",
  "tel:",
  "sms:",
  "intent:",
]);

/** Why a redirect address is not acceptable, or null when it is. */
export function redirectUriProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000) return "must be a non-empty string";
  if (/[\s<>"\\^`{|}]/.test(value)) return "contains characters that are not allowed in a URL";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "is not an absolute URL";
  }
  if (url.hash !== "" || value.includes("#")) return "must not contain a fragment";
  if (url.username !== "" || url.password !== "") return "must not contain credentials";
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:") {
    return LOOPBACK.has(url.hostname) ? null : "http is allowed only for localhost; use https";
  }
  if (FORBIDDEN_SCHEMES.has(url.protocol)) return `the ${url.protocol} scheme is not allowed`;
  // What is left is an app's own scheme (cursor://, vscode://, com.example.app:/), handed to that app by the system.
  return null;
}

const isLoopbackHttp = (url: URL) => url.protocol === "http:" && LOOPBACK.has(url.hostname);

/**
 * Exact match, with the one exception the specifications ask for: an app
 * listening on this computer picks a free port at the moment it starts, so
 * for http://localhost and friends the port is not compared.
 */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let want: URL;
  try {
    want = new URL(requested);
  } catch {
    return false;
  }
  if (!isLoopbackHttp(want) || redirectUriProblem(requested)) return false;
  return registered.some((r) => {
    try {
      const have = new URL(r);
      return (
        isLoopbackHttp(have) &&
        have.hostname === want.hostname &&
        have.pathname === want.pathname &&
        have.search === want.search
      );
    } catch {
      return false;
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Clients: registering, and looking one up                                    */
/* -------------------------------------------------------------------------- */

const cleanName = (raw: unknown): string => {
  const text = typeof raw === "string" ? raw : "";
  // Control characters and bidirectional marks could make a name display as something else.
  const safe = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return safe.slice(0, 80) || "An app without a name";
};

function readRedirectUris(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be a non-empty array.");
  }
  if (raw.length > MAX_REDIRECT_URIS) {
    throw new OAuthError("invalid_redirect_uri", `At most ${MAX_REDIRECT_URIS} redirect_uris are allowed.`);
  }
  for (const uri of raw) {
    const problem = redirectUriProblem(uri);
    if (problem) throw new OAuthError("invalid_redirect_uri", `redirect_uri ${JSON.stringify(uri)}: ${problem}.`);
  }
  return [...new Set(raw as string[])];
}

const httpsUrlOrNull = (raw: unknown): string | null => {
  if (typeof raw !== "string" || raw.length > 500) return null;
  try {
    return new URL(raw).protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
};

export interface RegisteredClient {
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: string;
  scope: string;
  client_uri?: string;
  client_secret?: string;
  client_secret_expires_at?: number;
}

/** Dynamic client registration (RFC 7591): an app introduces itself and is given a client id. */
export async function registerClient(db: Db, input: unknown, now = new Date()): Promise<RegisteredClient> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new OAuthError("invalid_client_metadata", "The body must be a JSON object of client metadata.");
  }
  const body = input as Record<string, unknown>;
  const redirectUris = readRedirectUris(body.redirect_uris);

  const method = body.token_endpoint_auth_method ?? "none";
  if (!AUTH_METHODS.includes(method as (typeof AUTH_METHODS)[number])) {
    throw new OAuthError(
      "invalid_client_metadata",
      `token_endpoint_auth_method must be one of: ${AUTH_METHODS.join(", ")}.`,
    );
  }
  if (Array.isArray(body.grant_types) && !body.grant_types.includes("authorization_code")) {
    throw new OAuthError("invalid_client_metadata", "grant_types must include authorization_code.");
  }
  if (Array.isArray(body.response_types) && !body.response_types.includes("code")) {
    throw new OAuthError("invalid_client_metadata", "response_types must include code.");
  }

  const clientSecret = method === "none" ? null : secret(SECRET_PREFIX);
  const [row] = await db
    .insert(oauthClients)
    .values({
      id: secret(CLIENT_PREFIX, 18),
      kind: "registered",
      name: cleanName(body.client_name),
      redirectUris,
      authMethod: method as string,
      secretHash: clientSecret ? hashToken(clientSecret) : null,
      clientUri: httpsUrlOrNull(body.client_uri),
      createdAt: now,
    })
    .returning();

  // Housekeeping, now and then: registrations nobody ever used, codes and tokens long expired.
  if (Math.random() < 0.05) await sweep(db, now).catch(() => undefined);

  const client = row!;
  return {
    client_id: client.id,
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: client.authMethod,
    scope: OAUTH_SCOPE,
    ...(client.clientUri ? { client_uri: client.clientUri } : {}),
    ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Removes what can no longer be used. Returns nothing; failure is harmless. */
export async function sweep(db: Db, now = new Date()): Promise<void> {
  const yesterday = new Date(now.getTime() - DAY_MS);
  await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, yesterday));
  await db.delete(oauthTokens).where(lt(oauthTokens.expiresAt, yesterday));
  await db.delete(oauthClients).where(
    and(
      lt(oauthClients.createdAt, new Date(now.getTime() - 30 * DAY_MS)),
      notExists(
        db
          .select({ one: sql`1` })
          .from(oauthGrants)
          .where(eq(oauthGrants.clientId, oauthClients.id)),
      ),
      notExists(
        db
          .select({ one: sql`1` })
          .from(oauthCodes)
          .where(eq(oauthCodes.clientId, oauthClients.id)),
      ),
    ),
  );
}

/** Reads a fetched metadata document into a client row, or says why it cannot be used. */
function clientFromDocument(url: string, doc: unknown) {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new OAuthError("invalid_client", "The client metadata document is not a JSON object.");
  }
  const d = doc as Record<string, unknown>;
  // The document must name the very URL it was fetched from: otherwise one site could speak for another.
  if (d.client_id !== url) {
    throw new OAuthError("invalid_client", "The client metadata document's client_id does not match its URL.");
  }
  let redirectUris: string[];
  try {
    redirectUris = readRedirectUris(d.redirect_uris);
  } catch (err) {
    throw new OAuthError("invalid_client", err instanceof OAuthError ? err.description : "Invalid redirect_uris.");
  }
  return { name: cleanName(d.client_name), redirectUris, clientUri: httpsUrlOrNull(d.client_uri) };
}

export interface ClientLookup {
  /** How to fetch a client's metadata document. Absent means "do not fetch": only stored clients are found. */
  fetchDocument?: ClientDocumentFetcher;
  now?: Date;
}

/**
 * Finds the app behind a client id: one that registered here, or one whose id
 * is a URL to its own metadata document (fetched, checked, and kept for an hour).
 */
export async function findClient(db: Db, clientId: string, opts: ClientLookup = {}): Promise<OAuthClientRow | null> {
  if (clientId.length > 500) return null;
  const now = opts.now ?? new Date();
  const [stored] = await db.select().from(oauthClients).where(eq(oauthClients.id, clientId));
  if (stored?.kind === "registered") return stored;
  if (!isClientDocumentUrl(clientId)) return null;

  const fresh = stored?.fetchedAt && now.getTime() - stored.fetchedAt.getTime() < DOCUMENT_FRESH_MS;
  if (fresh || !opts.fetchDocument) return stored ?? null;

  let doc: unknown;
  try {
    doc = await opts.fetchDocument(clientId);
  } catch {
    // Unreachable right now. A copy we already hold is better than turning a known app away.
    if (stored) return stored;
    throw new OAuthError("invalid_client", "The client metadata document could not be fetched.");
  }
  const values = clientFromDocument(clientId, doc);
  const [row] = await db
    .insert(oauthClients)
    .values({ id: clientId, kind: "document", authMethod: "none", ...values, createdAt: now, fetchedAt: now })
    .onConflictDoUpdate({ target: oauthClients.id, set: { ...values, fetchedAt: now } })
    .returning();
  return row!;
}

/* -------------------------------------------------------------------------- */
/* The authorization request: is it one we can show to the user?               */
/* -------------------------------------------------------------------------- */

export interface AuthorizeParams {
  response_type?: string | null;
  client_id?: string | null;
  redirect_uri?: string | null;
  code_challenge?: string | null;
  code_challenge_method?: string | null;
  scope?: string | null;
  state?: string | null;
  resource?: string | null;
}

export type AuthorizeCheck =
  | {
      ok: true;
      client: OAuthClientRow;
      redirectUri: string;
      codeChallenge: string;
      scope: string;
      resource: string;
      state: string | null;
    }
  /** `redirect` is where to send the user with the error, or null when it is not safe to send them anywhere. */
  | { ok: false; error: string; description: string; redirect: string | null };

/** Adds parameters to a redirect address, keeping any query it already has. */
export function redirectWith(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value != null) url.searchParams.set(key, value);
  }
  return url.toString();
}

const RESOURCE_FORMS = (origin: string) => [resourceOf(origin), `${resourceOf(origin)}/`, origin, `${origin}/`];

/**
 * Checks an authorization request in the order that matters for safety.
 *
 * Until the client and its redirect address are known to be genuine, an error
 * is shown HERE and the user is sent nowhere: redirecting to an address we
 * have not verified is how authorization codes get stolen. After that point,
 * errors travel back to the app on its redirect address, as the standard says.
 */
export async function checkAuthorizeRequest(
  db: Db,
  params: AuthorizeParams,
  origin: string,
  lookup: ClientLookup = {},
): Promise<AuthorizeCheck> {
  const stop = (error: string, description: string): AuthorizeCheck => ({
    ok: false,
    error,
    description,
    redirect: null,
  });

  if (!params.client_id) return stop("invalid_request", "The request does not say which app is asking (client_id).");
  let client: OAuthClientRow | null;
  try {
    client = await findClient(db, params.client_id, lookup);
  } catch (err) {
    return stop("invalid_client", err instanceof OAuthError ? err.description : "Unknown app.");
  }
  if (!client) return stop("invalid_client", "This app is not known to Twiggy. It needs to register first.");

  const redirectUri = params.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : null);
  if (!redirectUri) return stop("invalid_request", "The request does not say where to return to (redirect_uri).");
  if (!redirectUriMatches(client.redirectUris, redirectUri)) {
    return stop("invalid_request", "The return address in this request is not one the app registered.");
  }

  const state = params.state ?? null;
  const back = (error: string, description: string): AuthorizeCheck => ({
    ok: false,
    error,
    description,
    redirect: redirectWith(redirectUri, { error, error_description: description, state, iss: origin }),
  });

  if (params.response_type !== "code") {
    return back("unsupported_response_type", "Only response_type=code is supported.");
  }
  // PKCE is not optional: it is what stops a stolen code from being exchanged by anyone but the app that asked.
  if (!params.code_challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(params.code_challenge)) {
    return back("invalid_request", "A PKCE code_challenge is required.");
  }
  if (params.code_challenge_method !== "S256") {
    return back("invalid_request", "code_challenge_method must be S256.");
  }
  if (params.resource && !RESOURCE_FORMS(origin).includes(params.resource)) {
    return back("invalid_target", `This server issues tokens only for ${resourceOf(origin)}.`);
  }
  if (state && state.length > 2000) return back("invalid_request", "state is too long.");

  // One scope exists. Whatever else was asked for (offline_access and the like) is simply not granted.
  return {
    ok: true,
    client,
    redirectUri,
    codeChallenge: params.code_challenge,
    scope: OAUTH_SCOPE,
    resource: resourceOf(origin),
    state,
  };
}

/** The user said yes: mint a one-time code and return the address to send them back to. */
export async function approveAuthorization(
  db: Db,
  user: UserRow,
  request: Extract<AuthorizeCheck, { ok: true }>,
  origin: string,
  now = new Date(),
): Promise<string> {
  const code = secret(CODE_PREFIX);
  await db.insert(oauthCodes).values({
    codeHash: hashToken(code),
    userId: user.id,
    clientId: request.client.id,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    scope: request.scope,
    resource: request.resource,
    createdAt: now,
    expiresAt: new Date(now.getTime() + CODE_TTL_MS),
  });
  return redirectWith(request.redirectUri, { code, state: request.state, iss: origin });
}

/** The user said no. */
export const denyAuthorization = (request: Extract<AuthorizeCheck, { ok: true }>, origin: string) =>
  redirectWith(request.redirectUri, {
    error: "access_denied",
    error_description: "The user did not approve the request.",
    state: request.state,
    iss: origin,
  });

/* -------------------------------------------------------------------------- */
/* The token endpoint                                                          */
/* -------------------------------------------------------------------------- */

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface ClientCredentials {
  clientId: string | null;
  clientSecret: string | null;
}

/** Who is calling the token endpoint? Public clients are identified; confidential ones must prove it. */
async function authenticateClient(db: Db, creds: ClientCredentials): Promise<OAuthClientRow> {
  const invalid = () => new OAuthError("invalid_client", "Unknown client, or wrong client credentials.", 401);
  if (!creds.clientId) throw new OAuthError("invalid_request", "client_id is required.");
  const client = await findClient(db, creds.clientId);
  if (!client) throw invalid();
  if (client.authMethod !== "none") {
    if (!client.secretHash || !creds.clientSecret) throw invalid();
    if (!sameString(hashToken(creds.clientSecret), client.secretHash)) throw invalid();
  }
  return client;
}

async function issuePair(db: Db, grantId: string, scope: string, now: Date): Promise<TokenResponse> {
  const access = secret(ACCESS_PREFIX);
  const refresh = secret(REFRESH_PREFIX);
  await db.insert(oauthTokens).values([
    {
      id: newId("oat"),
      grantId,
      kind: "access",
      tokenHash: hashToken(access),
      createdAt: now,
      expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000),
    },
    {
      id: newId("ort"),
      grantId,
      kind: "refresh",
      tokenHash: hashToken(refresh),
      createdAt: now,
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
    },
  ]);
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refresh,
    scope,
  };
}

/** Ends a grant: no token of it works from this moment. */
async function endGrant(db: Db, grantId: string, now: Date): Promise<void> {
  await db
    .update(oauthGrants)
    .set({ revokedAt: now })
    .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)));
  await db.delete(oauthTokens).where(eq(oauthTokens.grantId, grantId));
}

const pkceChallengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

async function exchangeCode(
  db: Db,
  client: OAuthClientRow,
  form: Record<string, string>,
  now: Date,
): Promise<TokenResponse> {
  const bad = (description: string) => new OAuthError("invalid_grant", description);
  const code = form.code;
  const verifier = form.code_verifier;
  if (!code) throw new OAuthError("invalid_request", "code is required.");
  if (!verifier) throw new OAuthError("invalid_request", "code_verifier is required (PKCE).");

  const outcome = await db.transaction(async (tx): Promise<TokenResponse | OAuthError> => {
    const grantId = newId("grt");
    // The claim and the check are one statement: of two requests carrying the same code, one gets the row.
    const [claimed] = await tx
      .update(oauthCodes)
      .set({ usedAt: now, grantId })
      .where(and(eq(oauthCodes.codeHash, hashToken(code)), isNull(oauthCodes.usedAt)))
      .returning();

    if (!claimed) {
      // Unknown, or already used. A code presented twice means it leaked: whatever the first use created is ended.
      const [seen] = await tx
        .select()
        .from(oauthCodes)
        .where(eq(oauthCodes.codeHash, hashToken(code)));
      if (seen?.grantId) await endGrant(tx, seen.grantId, now);
      return bad("The authorization code is not valid, or was already used.");
    }
    // From here the code is spent, whatever happens next.
    if (claimed.clientId !== client.id) return bad("The authorization code was issued to another client.");
    if (claimed.expiresAt.getTime() <= now.getTime()) return bad("The authorization code has expired.");
    if (form.redirect_uri && form.redirect_uri !== claimed.redirectUri) {
      return bad("redirect_uri does not match the one in the authorization request.");
    }
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !sameString(pkceChallengeOf(verifier), claimed.codeChallenge)) {
      return bad("The PKCE code_verifier does not match the code_challenge.");
    }
    // If the app repeats which resource it wants the token for, it must be the one the user approved.
    const wanted = form.resource?.replace(/\/$/, "");
    if (wanted && wanted !== claimed.resource && wanted !== claimed.resource.replace(/\/mcp$/, "")) {
      return new OAuthError("invalid_target", "The resource does not match the one that was authorized.");
    }

    await tx.insert(oauthGrants).values({
      id: grantId,
      userId: claimed.userId,
      clientId: client.id,
      scope: claimed.scope,
      resource: claimed.resource,
      createdAt: now,
      lastUsedAt: now,
    });
    return issuePair(tx, grantId, claimed.scope, now);
  });

  if (outcome instanceof OAuthError) throw outcome;
  return outcome;
}

async function exchangeRefreshToken(
  db: Db,
  client: OAuthClientRow,
  form: Record<string, string>,
  now: Date,
): Promise<TokenResponse> {
  const bad = (description: string) => new OAuthError("invalid_grant", description);
  const token = form.refresh_token;
  if (!token) throw new OAuthError("invalid_request", "refresh_token is required.");
  const hash = hashToken(token);

  const outcome = await db.transaction(async (tx): Promise<TokenResponse | OAuthError> => {
    // Rotation: a refresh token works once. Claiming it and checking it are one statement.
    const [claimed] = await tx
      .update(oauthTokens)
      .set({ usedAt: now })
      .where(and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.kind, "refresh"), isNull(oauthTokens.usedAt)))
      .returning();

    if (!claimed) {
      const [seen] = await tx
        .select()
        .from(oauthTokens)
        .where(and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.kind, "refresh")));
      // An old refresh token coming back means two parties hold the same token chain: the app and a thief.
      // We cannot tell which is which, so the whole connection ends and the user approves again.
      if (seen?.usedAt && now.getTime() - seen.usedAt.getTime() > REFRESH_RACE_MS) {
        await endGrant(tx, seen.grantId, now);
      }
      return bad("The refresh token is not valid, or was already used.");
    }
    if (claimed.expiresAt.getTime() <= now.getTime()) return bad("The refresh token has expired.");

    const [grant] = await tx.select().from(oauthGrants).where(eq(oauthGrants.id, claimed.grantId));
    if (!grant || grant.revokedAt) return bad("This connection was revoked.");
    if (grant.clientId !== client.id) return bad("The refresh token was issued to another client.");

    await tx.update(oauthGrants).set({ lastUsedAt: now }).where(eq(oauthGrants.id, grant.id));
    // Access tokens that have run out are of no further use to anyone.
    await tx
      .delete(oauthTokens)
      .where(and(eq(oauthTokens.grantId, grant.id), eq(oauthTokens.kind, "access"), lt(oauthTokens.expiresAt, now)));
    return issuePair(tx, grant.id, grant.scope, now);
  });

  if (outcome instanceof OAuthError) throw outcome;
  return outcome;
}

/** POST /api/oauth/token: a code, or a refresh token, in exchange for tokens. */
export async function exchangeToken(
  db: Db,
  form: Record<string, string>,
  creds: ClientCredentials,
  now = new Date(),
): Promise<TokenResponse> {
  const grantType = form.grant_type;
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    throw new OAuthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token.");
  }
  const client = await authenticateClient(db, creds);
  return grantType === "authorization_code"
    ? exchangeCode(db, client, form, now)
    : exchangeRefreshToken(db, client, form, now);
}

/**
 * RFC 7009: an app hands a token back ("the user disconnected me").
 * Handing back a refresh token ends the whole connection. Nothing is revealed
 * about whether the token existed.
 */
export async function revokeToken(db: Db, token: string, creds: ClientCredentials, now = new Date()): Promise<void> {
  if (!token || token.length > 200) return;
  const client = await authenticateClient(db, creds);
  const [found] = await db
    .select({ token: oauthTokens, grant: oauthGrants })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .where(eq(oauthTokens.tokenHash, hashToken(token)));
  if (!found || found.grant.clientId !== client.id) return;
  if (found.token.kind === "refresh") await endGrant(db, found.grant.id, now);
  else await db.delete(oauthTokens).where(eq(oauthTokens.id, found.token.id));
}

/* -------------------------------------------------------------------------- */
/* Using an access token                                                       */
/* -------------------------------------------------------------------------- */

export interface OAuthContext {
  user: UserRow;
  grantId: string;
  clientId: string;
  scope: string;
}

/** Resolves an OAuth access token to its user, or null. Only the MCP endpoint calls this. */
export async function authenticateAccessToken(
  db: Db,
  rawToken: string | null | undefined,
  now = new Date(),
): Promise<OAuthContext | null> {
  if (!rawToken || rawToken.length > 200 || !rawToken.startsWith(ACCESS_PREFIX)) return null;
  const [found] = await db
    .select({ grant: oauthGrants, user: users })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .where(
      and(
        eq(oauthTokens.tokenHash, hashToken(rawToken)),
        eq(oauthTokens.kind, "access"),
        gt(oauthTokens.expiresAt, now),
        isNull(oauthGrants.revokedAt),
      ),
    );
  if (!found) return null;

  if (now.getTime() - (found.grant.lastUsedAt?.getTime() ?? 0) > LAST_USED_GRANULARITY_MS) {
    await db.update(oauthGrants).set({ lastUsedAt: now }).where(eq(oauthGrants.id, found.grant.id));
  }
  return { user: found.user, grantId: found.grant.id, clientId: found.grant.clientId, scope: found.grant.scope };
}

/* -------------------------------------------------------------------------- */
/* Connected apps: what the user sees and can end                              */
/* -------------------------------------------------------------------------- */

export interface ConnectionView {
  id: string;
  app_name: string;
  /** Where the app sends people back to after approval: the part of its identity it cannot fake. */
  returns_to: string;
  connected_at: string;
  last_used_at: string | null;
}

/** The host of a redirect address, or the scheme for an app's own (cursor://...). */
export function returnsTo(redirectUri: string | undefined): string {
  if (!redirectUri) return "unknown";
  try {
    const url = new URL(redirectUri);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return LOOPBACK.has(url.hostname) ? "an app on this computer" : url.hostname;
    }
    return `${url.protocol}//${url.hostname}`.replace(/\/\/$/, "");
  } catch {
    return "unknown";
  }
}

/** A user's live connections: approved, not revoked, and still holding a token that works or can be renewed. */
export async function listConnections(db: Db, userId: string, now = new Date()): Promise<ConnectionView[]> {
  const rows = await db
    .select({ grant: oauthGrants, client: oauthClients })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .where(and(eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)))
    .orderBy(desc(oauthGrants.createdAt));
  if (rows.length === 0) return [];

  const alive = await db
    .selectDistinct({ grantId: oauthTokens.grantId })
    .from(oauthTokens)
    .where(
      and(
        inArray(
          oauthTokens.grantId,
          rows.map((r) => r.grant.id),
        ),
        gt(oauthTokens.expiresAt, now),
        isNull(oauthTokens.usedAt),
      ),
    );
  const live = new Set(alive.map((a) => a.grantId));

  return rows
    .filter((r) => live.has(r.grant.id))
    .map(({ grant, client }) => ({
      id: grant.id,
      app_name: client.name,
      returns_to: returnsTo(client.redirectUris[0]),
      connected_at: grant.createdAt.toISOString(),
      last_used_at: grant.lastUsedAt?.toISOString() ?? null,
    }));
}

/** The user disconnects an app: its tokens stop working at once. */
export async function revokeConnection(db: Db, userId: string, grantId: string, now = new Date()): Promise<void> {
  const [grant] = await db
    .select()
    .from(oauthGrants)
    .where(and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
  if (!grant) throw notFound("CONNECTION_NOT_FOUND", "No such connected app.");
  await endGrant(db, grant.id, now);
}
