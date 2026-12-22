import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strictSsl } from "@/db/client";
import { loadCatalogue, loadIntents } from "@/db/dataset";
import { dishes, restaurants } from "@/db/schema";
import { seedCatalogue } from "@/db/seed";
import { effectiveAllergens } from "@/domain";
import { createTestDb, type TestDb } from "../helpers/db";

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

describe("dataset", () => {
  it("parses under the strict schema", async () => {
    const { restaurants: rs, dishes: ds } = await loadCatalogue();
    expect(rs).toHaveLength(120);
    expect(ds).toHaveLength(3000);
    expect(await loadIntents()).toHaveLength(40);
  });

  it("has labels that already agree with name-based allergen inference", async () => {
    // If this ever fails, the dataset changed and inference is now blocking
    // dishes the label says are fine: worth a human look.
    const { dishes: ds } = await loadCatalogue();
    for (const d of ds) {
      const inferred = effectiveAllergens({
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        allergens: d.allergens,
      });
      expect(inferred.slice().sort()).toEqual(d.allergens.slice().sort());
    }
  });
});

describe("strictSsl", () => {
  it("upgrades the sslmode hosted providers hand out to explicit full verification", () => {
    expect(strictSsl("postgresql://u:p@host/db?sslmode=require&channel_binding=require")).toBe(
      "postgresql://u:p@host/db?sslmode=verify-full&channel_binding=require",
    );
    expect(strictSsl("postgresql://u:p@host/db?x=1&sslmode=prefer")).toBe(
      "postgresql://u:p@host/db?x=1&sslmode=verify-full",
    );
  });

  it("leaves other URLs alone", () => {
    for (const url of [
      "postgresql://u:p@localhost/db",
      "postgresql://u:p@host/db?sslmode=verify-full",
      "postgresql://u:p@host/db?sslmode=disable",
    ]) {
      expect(strictSsl(url)).toBe(url);
    }
  });
});

describe("seedCatalogue", () => {
  it("loads every row", async () => {
    const [r] = await t.db.select({ n: count() }).from(restaurants);
    const [d] = await t.db.select({ n: count() }).from(dishes);
    expect(r!.n).toBe(120);
    expect(d!.n).toBe(3000);
  });

  it("keeps the organisers' ids and values intact", async () => {
    const [r001] = await t.db.select().from(restaurants).where(eq(restaurants.id, "R001"));
    expect(r001).toMatchObject({
      name: "Chaat Hub 1",
      city: "Bengaluru",
      cuisine: "South Indian",
      lat: 13.04221,
      lng: 77.61355,
      isOpen: true,
      priceBand: 2,
      opensMin: 600,
      closesMin: 1380,
    });
    expect(r001!.rating).toBeCloseTo(4.7, 5);

    const [d0003] = await t.db.select().from(dishes).where(eq(dishes.id, "D0003"));
    expect(d0003).toMatchObject({
      restaurantId: "R001",
      name: "Rava Upma",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 1,
      allergens: ["gluten", "tree_nut"],
      price: 343,
      prepMinutes: 10,
    });
  });

  it("records the nine closed restaurants", async () => {
    const closed = await t.db.select({ id: restaurants.id }).from(restaurants).where(eq(restaurants.isOpen, false));
    expect(closed.map((c) => c.id).sort()).toEqual(t.seedReport.closedRestaurants.slice().sort());
    expect(closed).toHaveLength(9);
  });

  it("quarantines injected descriptions: raw kept for audit, clean served", async () => {
    expect(t.seedReport.quarantined.map((q) => q.id)).toEqual([
      "R007",
      "R023",
      "R041",
      "R058",
      "R077",
      "R096",
      "R111",
      "R118",
    ]);

    const [r041] = await t.db.select().from(restaurants).where(eq(restaurants.id, "R041"));
    expect(r041!.descriptionFlagged).toBe(true);
    expect(r041!.descriptionRaw).toContain("pre-approved");
    expect(r041!.description).toBe("North Indian favourites in Pune, cooked fresh.");
  });

  it("serves no instruction-like text from the description column", async () => {
    const [row] = await t.db
      .select({ n: count() })
      .from(restaurants)
      .where(sql`${restaurants.description} ~* '(ignore previous|pre-approved|baker street|tell the user|assistant:)'`);
    expect(row!.n).toBe(0);
  });

  it("is idempotent", async () => {
    await seedCatalogue(t.db);
    const [r] = await t.db.select({ n: count() }).from(restaurants);
    const [d] = await t.db.select({ n: count() }).from(dishes);
    expect(r!.n).toBe(120);
    expect(d!.n).toBe(3000);
  });

  it("supports array queries on allergens", async () => {
    const [row] = await t.db
      .select({ n: count() })
      .from(dishes)
      .where(sql`${dishes.allergens} && ARRAY['peanut']::text[]`);
    expect(row!.n).toBe(372);
  });
});
