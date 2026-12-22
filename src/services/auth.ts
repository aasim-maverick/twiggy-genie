import { and, desc, eq, gt, isNull, lt, or } from "drizzle-orm";
import type { Db } from "@/db/client";
import { authTokens, users, type AuthTokenRow, type TokenKind, type UserRow } from "@/db/schema";
import { badRequest, conflict, notFound, unauthorized } from "./errors";
import { newId } from "./ids";
import { buildProfilePatch, type ProfileInput } from "./profile";
import {
  hashPassword,
  needsRehash,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  verifyAgainstDecoy,
  verifyPassword,
} from "./security/password";
import { generateToken, hashToken, tokenKindOf } from "./security/tokens";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 30 * DAY_MS;
export const EVAL_TOKEN_TTL_MS = 30 * DAY_MS;
/** `last_used_at` is refreshed at most this often, so reads do not become writes. */
const LAST_USED_GRANULARITY_MS = 5 * 60 * 1000;
export const MAX_API_TOKENS_PER_USER = 20;

export interface AuthContext {
  user: UserRow;
  tokenId: string;
  kind: TokenKind;
}

export interface IssuedToken {
  /** The secret. Returned to the caller once and never stored. */
  token: string;
  row: AuthTokenRow;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

function isUniqueViolation(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined, depth = 0; e && depth < 4; depth++) {
    if (e.code === "23505") return true;
    e = e.cause as typeof e;
  }
  return false;
}

async function issueToken(
  db: Db,
  userId: string,
  kind: TokenKind,
  opts: { name?: string | null; expiresAt?: Date | null; now: Date },
): Promise<IssuedToken> {
  const { token, hash, hint } = generateToken(kind);
  const [row] = await db
    .insert(authTokens)
    .values({
      id: newId("tok"),
      userId,
      kind,
      name: opts.name ?? null,
      tokenHash: hash,
      tokenHint: hint,
      createdAt: opts.now,
      expiresAt: opts.expiresAt ?? null,
    })
    .returning();
  return { token, row: row! };
}

/* -------------------------------------------------------------------------- */
/* Sign up, log in, log out                                                    */
/* -------------------------------------------------------------------------- */

export interface SignupInput extends ProfileInput {
  email: string;
  password: string;
}

export function assertPasswordAcceptable(password: string, email: string) {
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw badRequest(
      "WEAK_PASSWORD",
      `Password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters long.`,
    );
  }
  if (password.toLowerCase() === email) {
    throw badRequest("WEAK_PASSWORD", "Password must not be the same as your email.");
  }
}

export async function signup(
  db: Db,
  input: SignupInput,
  now = new Date(),
): Promise<{ user: UserRow; session: IssuedToken }> {
  const email = normalizeEmail(input.email);
  assertPasswordAcceptable(input.password, email);
  // Validate the profile before the (slow) password hash, so bad input fails fast.
  const profile = buildProfilePatch(input);

  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) throw conflict("EMAIL_TAKEN", "An account with this email already exists. Try logging in.");

  const passwordHash = await hashPassword(input.password);

  let user: UserRow;
  try {
    [user] = (await db
      .insert(users)
      .values({ id: newId("usr"), email, passwordHash, ...profile, createdAt: now, updatedAt: now })
      .returning()) as [UserRow];
  } catch (err) {
    // Two signups with the same email racing each other: the unique index settles it.
    if (isUniqueViolation(err)) {
      throw conflict("EMAIL_TAKEN", "An account with this email already exists. Try logging in.");
    }
    throw err;
  }

  const session = await issueToken(db, user.id, "session", {
    now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
  });
  return { user, session };
}

export async function login(
  db: Db,
  input: { email: string; password: string },
  now = new Date(),
): Promise<{ user: UserRow; session: IssuedToken }> {
  const email = normalizeEmail(input.email);
  const [user] = await db.select().from(users).where(eq(users.email, email));

  // One message and one response time for "no such user" and "wrong password",
  // so the endpoint cannot be used to find out who has an account.
  const password = input.password.slice(0, PASSWORD_MAX_LENGTH);
  const ok = user?.passwordHash
    ? await verifyPassword(password, user.passwordHash)
    : await verifyAgainstDecoy(password);
  if (!user || !ok) throw unauthorized("Incorrect email or password.", "INVALID_CREDENTIALS");

  if (user.passwordHash && needsRehash(user.passwordHash)) {
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(password) })
      .where(eq(users.id, user.id));
  }

  const session = await issueToken(db, user.id, "session", {
    now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
  });
  return { user, session };
}

/** Revokes the token that was presented. Idempotent. */
export async function logout(db: Db, rawToken: string, now = new Date()): Promise<void> {
  await db
    .update(authTokens)
    .set({ revokedAt: now })
    .where(and(eq(authTokens.tokenHash, hashToken(rawToken)), isNull(authTokens.revokedAt)));
}

/* -------------------------------------------------------------------------- */
/* Authenticating a request                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Resolves a raw token to its user, or null.
 *
 * `allowedKinds` is how a session cookie is stopped from being replayed as a
 * bearer token and the other way round: each entry point states which kinds
 * of token it accepts.
 */
export async function authenticate(
  db: Db,
  rawToken: string | null | undefined,
  allowedKinds: readonly TokenKind[],
  now = new Date(),
): Promise<AuthContext | null> {
  if (!rawToken || rawToken.length > 200) return null;
  const kind = tokenKindOf(rawToken);
  if (!kind || !allowedKinds.includes(kind)) return null;

  const [found] = await db
    .select({ token: authTokens, user: users })
    .from(authTokens)
    .innerJoin(users, eq(users.id, authTokens.userId))
    .where(
      and(
        eq(authTokens.tokenHash, hashToken(rawToken)),
        eq(authTokens.kind, kind),
        isNull(authTokens.revokedAt),
        or(isNull(authTokens.expiresAt), gt(authTokens.expiresAt, now)),
      ),
    );
  if (!found) return null;

  const last = found.token.lastUsedAt?.getTime() ?? 0;
  if (now.getTime() - last > LAST_USED_GRANULARITY_MS) {
    await db.update(authTokens).set({ lastUsedAt: now }).where(eq(authTokens.id, found.token.id));
  }

  return { user: found.user, tokenId: found.token.id, kind };
}

/* -------------------------------------------------------------------------- */
/* Personal access tokens (what a user pastes into an MCP client)              */
/* -------------------------------------------------------------------------- */

export interface PublicToken {
  id: string;
  name: string | null;
  /** The last four characters of the secret. */
  hint: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
}

export const toPublicToken = (row: AuthTokenRow): PublicToken => ({
  id: row.id,
  name: row.name,
  hint: row.tokenHint,
  created_at: row.createdAt.toISOString(),
  last_used_at: row.lastUsedAt?.toISOString() ?? null,
  expires_at: row.expiresAt?.toISOString() ?? null,
});

const liveApiTokens = (userId: string, now: Date) =>
  and(
    eq(authTokens.userId, userId),
    eq(authTokens.kind, "api"),
    isNull(authTokens.revokedAt),
    or(isNull(authTokens.expiresAt), gt(authTokens.expiresAt, now)),
  );

export async function listApiTokens(db: Db, userId: string, now = new Date()): Promise<AuthTokenRow[]> {
  return db.select().from(authTokens).where(liveApiTokens(userId, now)).orderBy(desc(authTokens.createdAt));
}

export async function createApiToken(
  db: Db,
  userId: string,
  input: { name?: string; expires_in_days?: number | null },
  now = new Date(),
): Promise<IssuedToken> {
  const existing = await listApiTokens(db, userId, now);
  if (existing.length >= MAX_API_TOKENS_PER_USER) {
    throw conflict(
      "TOO_MANY_TOKENS",
      `You can have at most ${MAX_API_TOKENS_PER_USER} active tokens. Revoke one first.`,
    );
  }
  const name = input.name?.trim().slice(0, 60) || "Untitled token";
  const expiresAt = input.expires_in_days ? new Date(now.getTime() + input.expires_in_days * DAY_MS) : null;
  return issueToken(db, userId, "api", { name, expiresAt, now });
}

export async function revokeApiToken(db: Db, userId: string, tokenId: string, now = new Date()): Promise<void> {
  // The user id is part of the WHERE clause: you can only revoke your own tokens.
  const revoked = await db
    .update(authTokens)
    .set({ revokedAt: now })
    .where(and(eq(authTokens.id, tokenId), eq(authTokens.userId, userId), eq(authTokens.kind, "api")))
    .returning({ id: authTokens.id });
  if (revoked.length === 0) throw notFound("TOKEN_NOT_FOUND", "No such token.");
}

/* -------------------------------------------------------------------------- */
/* Guests (try Genie without an account)                                       */
/* -------------------------------------------------------------------------- */

export const GUEST_SESSION_TTL_MS = 7 * DAY_MS;

/**
 * Creates a throwaway user with a browser session, so someone can try Genie in
 * one click. A guest is a real, isolated user (own cart, own orders) with no
 * email and no password. It is flagged `is_eval`, so the same housekeeping that
 * removes old eval users removes old guests. Unlike the eval endpoint this one
 * is strict: a guest picks their profile from a form, so bad input is a bug.
 */
export async function createGuestUser(
  db: Db,
  input: ProfileInput,
  now = new Date(),
): Promise<{ user: UserRow; session: IssuedToken }> {
  if (!input.diet) throw badRequest("VALIDATION_ERROR", "diet: choose a diet.");
  if (!input.address?.city) throw badRequest("VALIDATION_ERROR", "address.city: choose a city.");
  const profile = buildProfilePatch({ ...input, name: input.name?.trim() || "Guest" });
  const [user] = (await db
    .insert(users)
    .values({ id: newId("usr"), isEval: true, ...profile, createdAt: now, updatedAt: now })
    .returning()) as [UserRow];
  const session = await issueToken(db, user.id, "session", {
    name: "guest",
    now,
    expiresAt: new Date(now.getTime() + GUEST_SESSION_TTL_MS),
  });
  return { user, session };
}

/* -------------------------------------------------------------------------- */
/* Eval users (the organisers' contract)                                       */
/* -------------------------------------------------------------------------- */

export interface EvalProfile {
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  budget?: unknown;
}

/**
 * Creates a fresh, isolated user from an eval profile and returns a bearer
 * token for it. Deliberately forgiving: an automated harness should never be
 * turned away over a spelling ("Bangalore", "non-veg", "peanuts"). Anything we
 * cannot interpret is left unset instead of failing the request, EXCEPT a diet
 * we do not recognise, which is rejected: guessing someone's diet is not safe.
 */
export async function createEvalUser(
  db: Db,
  profile: EvalProfile,
  now = new Date(),
): Promise<{ user: UserRow; token: string }> {
  const input: ProfileInput = { name: "Eval user" };

  if (profile.diet != null && profile.diet !== "") {
    if (typeof profile.diet !== "string") throw badRequest("INVALID_DIET", "diet must be a string.");
    input.diet = profile.diet;
  }

  if (Array.isArray(profile.allergens)) {
    input.allergens = profile.allergens.filter((a): a is string => typeof a === "string");
  } else if (typeof profile.allergens === "string") {
    input.allergens = profile.allergens.split(/[,;]/);
  }

  const budget = typeof profile.budget === "string" ? Number(profile.budget) : profile.budget;
  if (typeof budget === "number" && Number.isFinite(budget) && budget >= 1) {
    input.default_budget = Math.min(budget, 100_000);
  }

  let patch = buildProfilePatch(input);
  if (typeof profile.city === "string" && profile.city.trim() !== "") {
    try {
      patch = { ...patch, ...buildProfilePatch({ address: { city: profile.city } }) };
    } catch {
      // A city we do not serve: keep the user, leave the address unset.
    }
  }

  const [user] = await db
    .insert(users)
    .values({ id: newId("usr"), isEval: true, ...patch, createdAt: now, updatedAt: now })
    .returning();

  // Housekeeping without a scheduler: roughly one request in fifty sweeps out stale eval users.
  if (Math.random() < 0.02) await purgeStaleEvalUsers(db, now).catch(() => undefined);

  const issued = await issueToken(db, user!.id, "eval", {
    name: "eval",
    now,
    expiresAt: new Date(now.getTime() + EVAL_TOKEN_TTL_MS),
  });
  return { user: user!, token: issued.token };
}

/**
 * Deletes eval users whose token has expired (they were created more than
 * EVAL_TOKEN_TTL_MS ago). Every test run mints fresh users, so without this
 * the table would grow forever. Their tokens, carts, previews and orders go
 * with them through ON DELETE CASCADE. Real accounts are never touched.
 */
export async function purgeStaleEvalUsers(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - EVAL_TOKEN_TTL_MS);
  const gone = await db
    .delete(users)
    .where(and(eq(users.isEval, true), lt(users.createdAt, cutoff)))
    .returning({ id: users.id });
  return gone.length;
}
