import { createHash, randomBytes } from "node:crypto";
import type { TokenKind } from "@/db/schema";

/**
 * Bearer tokens.
 *
 * A token is 32 random bytes (256 bits) with a readable prefix:
 *   twg_sess_...  browser session      twg_pat_...  personal access token
 *   twg_eval_...  organisers' eval token
 *
 * We store only SHA-256(token). A fast hash is correct here, unlike for
 * passwords: slow hashes exist to make guessing low-entropy secrets expensive,
 * and a 256-bit random value cannot be guessed at any speed. A fast hash also
 * keeps every authenticated request cheap. If the database leaks, the hashes
 * cannot be turned back into usable tokens.
 */
const PREFIX: Record<TokenKind, string> = { session: "twg_sess_", api: "twg_pat_", eval: "twg_eval_" };

export function generateToken(kind: TokenKind): { token: string; hash: string; hint: string } {
  const token = PREFIX[kind] + randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token), hint: token.slice(-4) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Tells a token's kind from its prefix without touching the database. */
export function tokenKindOf(token: string): TokenKind | null {
  for (const kind of Object.keys(PREFIX) as TokenKind[]) {
    if (token.startsWith(PREFIX[kind])) return kind;
  }
  return null;
}
