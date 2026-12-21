import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Password hashing with scrypt (built into Node, memory-hard, no native
 * add-on to compile, which matters on serverless hosts).
 *
 * Parameters are one of OWASP's recommended scrypt settings: N=2^15, r=8, p=3.
 * They are written INTO each hash, so they can be raised later: old hashes
 * still verify with their own parameters and `needsRehash` tells the login
 * flow to upgrade them the next time the user signs in.
 *
 * Stored format:  scrypt$N=32768,r=8,p=3$<salt b64url>$<key b64url>
 */
const CURRENT = { N: 2 ** 15, r: 8, p: 3 } as const;
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;

export const PASSWORD_MIN_LENGTH = 8;
/** scrypt cost grows with input size; a cap stops someone posting a 10 MB "password". */
export const PASSWORD_MAX_LENGTH = 128;

function scrypt(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password.normalize("NFKC"), salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

const options = (p: { N: number; r: number; p: number }): ScryptOptions => ({
  N: p.N,
  r: p.r,
  p: p.p,
  maxmem: 256 * p.N * p.r, // twice what scrypt needs; Node's default ceiling is too low for N=2^15
});

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await scrypt(password, salt, KEY_LENGTH, options(CURRENT));
  return `scrypt$N=${CURRENT.N},r=${CURRENT.r},p=${CURRENT.p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

function parse(stored: string) {
  const [scheme, params, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !params || !salt || !key) return null;
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(params);
  if (!m) return null;
  return {
    params: { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) },
    salt: Buffer.from(salt, "base64url"),
    key: Buffer.from(key, "base64url"),
  };
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parse(stored);
  if (!parsed) return false;
  const candidate = await scrypt(password, parsed.salt, parsed.key.length, options(parsed.params));
  return candidate.length === parsed.key.length && timingSafeEqual(candidate, parsed.key);
}

export function needsRehash(stored: string): boolean {
  const parsed = parse(stored);
  if (!parsed) return true;
  const { N, r, p } = parsed.params;
  return N !== CURRENT.N || r !== CURRENT.r || p !== CURRENT.p;
}

let decoy: Promise<string> | null = null;

/**
 * Burns the same CPU time as a real check. Used when the email is unknown, so
 * a fast "no such user" reply cannot be told apart from a slow "wrong password".
 */
export async function verifyAgainstDecoy(password: string): Promise<false> {
  decoy ??= hashPassword("decoy-password-that-nobody-has");
  await verifyPassword(password, await decoy);
  return false;
}
