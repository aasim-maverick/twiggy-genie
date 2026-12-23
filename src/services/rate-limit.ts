import { lt, sql } from "drizzle-orm";
import { config } from "@/config";
import type { Db } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { tooManyRequests } from "./errors";

export interface RateLimitRule {
  /** Most requests allowed per window. */
  limit: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window rate limiter backed by Postgres.
 *
 * Why the database and not a Map in memory: on serverless hosting each
 * instance has its own memory and there can be many instances, so an
 * in-memory counter limits nothing. One atomic upsert per check is cheap and
 * correct everywhere.
 */
export async function consumeRateLimit(
  db: Db,
  key: string,
  rule: RateLimitRule,
  now: Date = new Date(),
): Promise<RateLimitResult> {
  const windowMs = rule.windowSeconds * 1000;
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);

  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.key, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count });

  // Housekeeping on roughly 1 in 50 calls keeps the table from growing forever
  // without needing a scheduled job.
  if (Math.random() < 0.02) {
    await db.delete(rateLimits).where(lt(rateLimits.windowStart, new Date(now.getTime() - 24 * 3600 * 1000)));
  }

  const count = row?.count ?? 1;
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now.getTime()) / 1000));
  return { allowed: count <= rule.limit, remaining: Math.max(0, rule.limit - count), retryAfterSeconds };
}

/** Throws RATE_LIMITED (HTTP 429) when the key is over its limit. */
export async function enforceRateLimit(db: Db, key: string, rule: RateLimitRule, now: Date = new Date()) {
  if (config.rateLimitDisabled()) return;
  const result = await consumeRateLimit(db, key, rule, now);
  if (!result.allowed) throw tooManyRequests(result.retryAfterSeconds);
}

export const RATE_LIMITS = {
  /** Per IP: slows down password spraying across many accounts. */
  loginPerIp: { limit: 30, windowSeconds: 5 * 60 },
  /** Per email: slows down guessing one account from many IPs. */
  loginPerEmail: { limit: 10, windowSeconds: 15 * 60 },
  signupPerIp: { limit: 20, windowSeconds: 60 * 60 },
  /** Guest passes are cheap to create but still rows in a database. */
  guestPerIp: { limit: 60, windowSeconds: 60 * 60 },
  /** Generous: an automated test harness may mint a token per test, in parallel. */
  evalTokenPerIp: { limit: 300, windowSeconds: 60 },
  apiTokenPerUser: { limit: 30, windowSeconds: 60 * 60 },
  /** Per user on /mcp: far above what an agent needs, low enough to stop a runaway loop. */
  mcpPerUser: { limit: 600, windowSeconds: 60 },
  /** Per user on Genie: each message costs model calls, so this is tighter than the plain API. */
  chatPerUser: { limit: 30, windowSeconds: 60 },
  /** Per user on voice transcription: each recording is one model call. */
  voicePerUser: { limit: 20, windowSeconds: 60 },
  /** OAuth client registration is open to anyone, and an assistant's servers register for many users from few addresses. */
  oauthRegisterPerIp: { limit: 120, windowSeconds: 60 * 60 },
  oauthTokenPerIp: { limit: 300, windowSeconds: 60 },
  /** Checking an authorization request may fetch an app's metadata document. */
  oauthAuthorizePerIp: { limit: 60, windowSeconds: 60 },
  oauthDecisionPerUser: { limit: 30, windowSeconds: 60 },
} satisfies Record<string, RateLimitRule>;
