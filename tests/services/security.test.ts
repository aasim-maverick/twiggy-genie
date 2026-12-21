import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumeRateLimit } from "@/services/rate-limit";
import { hashPassword, needsRehash, verifyPassword } from "@/services/security/password";
import { generateToken, hashToken, tokenKindOf } from "@/services/security/tokens";
import { createTestDb, type TestDb } from "../helpers/db";

describe("passwords", () => {
  it("verifies the right password and rejects the wrong one", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("correct horse batterx", hash)).toBe(false);
  });

  it("never stores the password and salts every hash", async () => {
    const a = await hashPassword("same password");
    const b = await hashPassword("same password");
    expect(a).not.toContain("same password");
    expect(a).not.toBe(b);
    expect(a).toMatch(/^scrypt\$N=32768,r=8,p=3\$[\w-]+\$[\w-]+$/);
  });

  it("verifies hashes made with older parameters and asks for an upgrade", async () => {
    // A hash produced with a weaker cost (N=2^14, p=1): must still verify, and be flagged.
    const { scryptSync } = await import("node:crypto");
    const salt = Buffer.from("0123456789abcdef");
    const key = scryptSync("old password", salt, 32, { N: 16384, r: 8, p: 1 });
    const old = `scrypt$N=16384,r=8,p=1$${salt.toString("base64url")}$${key.toString("base64url")}`;
    expect(await verifyPassword("old password", old)).toBe(true);
    expect(needsRehash(old)).toBe(true);
    expect(needsRehash(await hashPassword("x".repeat(10)))).toBe(false);
  });

  it("rejects malformed stored hashes instead of throwing", async () => {
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
    expect(await verifyPassword("anything", "bcrypt$whatever$a$b")).toBe(false);
  });
});

describe("tokens", () => {
  it("are long, random, prefixed by kind, and stored only as a hash", () => {
    const a = generateToken("api");
    const b = generateToken("api");
    expect(a.token).toMatch(/^twg_pat_[\w-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).not.toContain(a.token);
    expect(a.hint).toBe(a.token.slice(-4));
  });

  it("reveal their kind from the prefix", () => {
    expect(tokenKindOf(generateToken("session").token)).toBe("session");
    expect(tokenKindOf(generateToken("eval").token)).toBe("eval");
    expect(tokenKindOf("something-else")).toBeNull();
  });
});

describe("rate limiter", () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.close();
  });

  const rule = { limit: 3, windowSeconds: 60 };
  const at = (s: number) => new Date(Date.UTC(2026, 11, 21, 12, 0, s));

  it("allows up to the limit, then blocks", async () => {
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await consumeRateLimit(t.db, "k1", rule, at(1)));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false, false]);
    expect(results[2]!.remaining).toBe(0);
    expect(results[3]!.retryAfterSeconds).toBe(59);
  });

  it("starts fresh in the next window", async () => {
    expect((await consumeRateLimit(t.db, "k1", rule, at(61))).allowed).toBe(true);
  });

  it("counts each key separately", async () => {
    for (let i = 0; i < 3; i++) await consumeRateLimit(t.db, "k2", rule, at(1));
    expect((await consumeRateLimit(t.db, "k2", rule, at(2))).allowed).toBe(false);
    expect((await consumeRateLimit(t.db, "k3", rule, at(2))).allowed).toBe(true);
  });

  it("does not lose counts under concurrency", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => consumeRateLimit(t.db, "k4", rule, at(5))));
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
  });
});
