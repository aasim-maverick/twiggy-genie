import { describe, expect, it } from "vitest";
import {
  activityOf,
  cardsOf,
  cartSignature,
  chipsOf,
  describeChatError,
  notesForPeople,
  planLabel,
  stepsOf,
  tidySummary,
  viewOf,
} from "@/web/lib/trace";
import type { GenieMessage, ToolOutput } from "@/web/lib/types";

/**
 * The rules that decide what a Genie reply looks like on screen: which tool
 * calls become trace rows, and which results earn a card.
 */

let n = 0;
const call = (toolName: string, input: unknown, output?: ToolOutput, state?: string) => ({
  type: "dynamic-tool",
  toolName,
  toolCallId: `call_${++n}`,
  state: state ?? (output ? "output-available" : "input-available"),
  input,
  output,
});
const ok = (summary: string, data: Record<string, unknown> = {}): ToolOutput => ({ ok: true, summary, data });
const refused = (code: string, message: string, details: Record<string, unknown> = {}): ToolOutput => ({
  ok: false,
  summary: `REFUSED (${code}): ${message}`,
  error: { code, message, details },
});
const message = (parts: unknown[], metadata?: unknown): GenieMessage =>
  ({ id: `m${++n}`, role: "assistant", parts, metadata }) as GenieMessage;

const search = ok("3 restaurants match.", { restaurants: [{ id: "R001" }], alternatives: [], notes: [] });
const preview = ok("NOT PLACED YET. Preview: ...", {
  confirmation_id: "cnf_abc",
  expires_at: "2026-12-22T10:10:00Z",
  order: { items: [], total: 343 },
});
const placed = ok("ORDER PLACED.", { order_id: "ord_1", status: "PLACED" });

describe("trace steps", () => {
  it("turns each tool call into a row with a readable title, chips and outcome", () => {
    const steps = stepsOf(
      message([
        { type: "text", text: "Looking." },
        call(
          "search_restaurants",
          { query: "dosa", max_price: 300, min_spice: 3, exclude_allergens: ["tree_nut"], limit: 6 },
          search,
        ),
        call("add_to_cart", { dish_id: "D0001", quantity: 2 }),
      ]),
    );
    expect(steps.map((s) => [s.tool, s.state, s.title])).toEqual([
      ["search_restaurants", "ok", "Searched restaurants"],
      ["add_to_cart", "running", "Adding to the cart"],
    ]);
    expect(steps[0]!.chips).toEqual(["“dosa”", "under ₹300", "spice 3+", "no tree nut"]);
    expect(steps[0]!.summary).toBe("3 restaurants match.");
    expect(steps[1]!.chips).toEqual(["D0001", "× 2"]);
  });

  it("shows a refusal as refused, with its code and the reason without the prefix", () => {
    const [step] = stepsOf(
      message([
        call("add_to_cart", { dish_id: "D0156" }, refused("ALLERGEN_CONFLICT", "Peanut Chikki contains peanut.")),
      ]),
    );
    expect(step).toMatchObject({
      state: "refused",
      title: "Did not add",
      code: "ALLERGEN_CONFLICT",
      summary: "Peanut Chikki contains peanut.",
    });
  });

  it("marks a call whose execution threw as failed", () => {
    const [step] = stepsOf(message([call("view_cart", {}, undefined, "output-error")]));
    expect(step!.state).toBe("failed");
  });

  it("never prints a secret-looking value in full", () => {
    expect(chipsOf({ confirmation_id: "cnf_0123456789abcdefghij" })).toEqual(["confirmation cnf_…ghij"]);
    expect(chipsOf({ query: "", city: null })).toEqual([]);
  });

  it("keeps long summaries to a sentence or two", () => {
    const long = `REFUSED (X): ${"First sentence that is long enough to count as one. ".repeat(8)}`;
    const tidy = tidySummary(long);
    expect(tidy.length).toBeLessThanOrEqual(181);
    expect(tidy.endsWith(".") || tidy.endsWith("…")).toBe(true);
    expect(tidy).not.toMatch(/^REFUSED/);
  });
});

describe("which results get a card", () => {
  const kinds = (parts: unknown[]) => cardsOf(stepsOf(message(parts))).map((c) => c.kind);

  it("shows the options when the turn ended at looking", () => {
    expect(kinds([call("search_restaurants", {}, search)])).toEqual(["search"]);
    expect(kinds([call("get_menu", { restaurant_id: "R001" }, ok("Menu.", { dishes: [] }))])).toEqual(["menu"]);
  });

  it("shows only the latest of several searches", () => {
    expect(kinds([call("search_restaurants", {}, search), call("search_restaurants", {}, search)])).toEqual(["search"]);
  });

  it("shows the bill, not the options, once Genie built a cart", () => {
    expect(
      kinds([
        call("search_restaurants", {}, search),
        call("add_to_cart", { dish_id: "D0001" }, ok("Added.")),
        call("preview_order", {}, preview),
      ]),
    ).toEqual(["bill"]);
  });

  it("drops a bill that the cart has moved on from", () => {
    expect(
      kinds([call("preview_order", {}, preview), call("update_cart_item", { dish_id: "D0001" }, ok("Now 2."))]),
    ).toEqual([]);
  });

  it("shows a guardrail refusal with its safe alternatives, once per dish", () => {
    const blocked = refused("ALLERGEN_CONFLICT", "Contains peanut.", {
      dish_id: "D0156",
      violations: [{ code: "ALLERGEN_CONFLICT", message: "Peanut Chikki contains peanut, which you avoid." }],
      safe_alternatives: [{ id: "D0157", name: "Gulab Jamun" }],
    });
    const cards = cardsOf(
      stepsOf(message([call("add_to_cart", { dish_id: "D0156" }, blocked), call("add_to_cart", {}, blocked)])),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      kind: "blocked",
      code: "ALLERGEN_CONFLICT",
      reasons: ["Peanut Chikki contains peanut, which you avoid."],
      alternatives: [{ id: "D0157" }],
    });
  });

  it("does not make a card of an ordinary refusal or of the confirmation gate", () => {
    expect(kinds([call("place_order", {}, refused("CONFIRMATION_GATE", "The user has not confirmed."))])).toEqual([]);
    expect(kinds([call("add_to_cart", {}, refused("DISH_NOT_FOUND", "No such dish."))])).toEqual([]);
  });

  it("shows the second-confirmation notice with the reasons and the limit", () => {
    const again = refused("RECONFIRMATION_REQUIRED", "NOT PLACED YET.", {
      total: 2340,
      reasons: ["HIGH_VALUE", "OVER_BUDGET"],
      budget: { limit: 500 },
      reconfirmation_code: "rc_1",
    });
    expect(cardsOf(stepsOf(message([call("place_order", {}, again)])))).toEqual([
      expect.objectContaining({ kind: "reconfirm", total: 2340, reasons: ["HIGH_VALUE", "OVER_BUDGET"], limit: 500 }),
    ]);
  });

  it("shows the order once it is placed, tracked or cancelled", () => {
    expect(cardsOf(stepsOf(message([call("place_order", {}, placed)])))[0]).toMatchObject({
      kind: "order",
      event: "placed",
    });
    expect(cardsOf(stepsOf(message([call("track_order", {}, placed)])))[0]).toMatchObject({ event: "status" });
    expect(cardsOf(stepsOf(message([call("cancel_order", {}, placed)])))[0]).toMatchObject({ event: "cancelled" });
  });
});

describe("the whole view of a turn", () => {
  it("carries the words, the plan and whether work is still going on", () => {
    const view = viewOf(
      message([call("search_restaurants", { query: "dosa" }), { type: "text", text: " Here you go. " }], {
        plan: { mode: "act", code: "ACTIONABLE", reason: "Clear." },
        model: "m",
        started_at: "t",
      }),
    );
    expect(view).toMatchObject({ text: "Here you go.", working: true, plan: { mode: "act" } });
    expect(planLabel(view.plan!)).toEqual({ mode: "Acted", because: "the request was clear enough" });
  });

  it("names every plan the server can send", () => {
    for (const code of [
      "CONFIRMED",
      "CONFIRMED_AGAIN",
      "DECLINED",
      "YES_TO_SOMETHING_ELSE",
      "NOTHING_TO_REFER_TO",
      "NO_SPECIFICS",
      "QUESTION_ALREADY_ASKED",
      "FOLLOW_UP",
      "YOUR_CHOICE",
      "OFFER_USUAL",
      "USUAL",
      "SUGGEST",
      "ACTIONABLE",
    ] as const) {
      expect(planLabel({ mode: "act", code, reason: "" }).because).not.toBe(code);
    }
  });
});

describe("keeping the cart panel live", () => {
  it("counts finished cart and order calls, not running ones or the user's own messages", () => {
    const messages = [
      { role: "user" as const, parts: [{ type: "text", text: "add it" }] },
      message([
        call("search_restaurants", {}, search),
        call("add_to_cart", {}, ok("Added.")),
        call("add_to_cart", {}, refused("ALLERGEN_CONFLICT", "No.")),
        call("update_cart_item", {}),
      ]),
      message([call("place_order", {}, placed), call("track_order", {}, placed)]),
    ] as GenieMessage[];
    expect(activityOf(messages)).toEqual({ cart: 3, order: 2 });
  });

  it("recognises the same cart whatever the order of its lines", () => {
    const a = cartSignature([
      { dish_id: "D2", quantity: 1 },
      { dish_id: "D1", quantity: 2 },
    ]);
    expect(a).toBe(
      cartSignature([
        { dish_id: "D1", quantity: 2 },
        { dish_id: "D2", quantity: 1 },
      ]),
    );
    expect(a).not.toBe(cartSignature([{ dish_id: "D1", quantity: 2 }]));
  });
});

describe("words meant for an assistant are not shown to a person", () => {
  it("drops advice about tool parameters and keeps the rest", () => {
    expect(
      notesForPeople([
        "Only dishes up to ₹500 are shown (the default budget). Pass ignore_budget to see pricier ones.",
        "All 23 dishes matching “Peanut Chikki” contain peanuts.",
        "Use include_unsafe to list them.",
      ]),
    ).toEqual([
      "Only dishes up to ₹500 are shown (the default budget).",
      "All 23 dishes matching “Peanut Chikki” contain peanuts.",
    ]);
  });
});

describe("explaining a failed turn", () => {
  it("reads the API's JSON errors", () => {
    const limit = describeChatError(
      new Error(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Too many requests." } })),
    );
    expect(limit).toEqual({ kind: "limit", message: "Too many requests." });
    expect(
      describeChatError(new Error(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Sign in." } })))?.kind,
    ).toBe("signed_out");
    // No model key on the server is a configuration problem, not a busy model.
    expect(
      describeChatError(new Error(JSON.stringify({ error: { code: "GENIE_UNAVAILABLE", message: "No key." } }))),
    ).toEqual({ kind: "error", message: "No key." });
  });

  it("reads the coded messages Genie's stream sends when the model fails", () => {
    expect(describeChatError(new Error("GENIE_BUSY: The model is out of quota. Try again in a minute."))).toEqual({
      kind: "busy",
      message: "The model is out of quota. Try again in a minute.",
    });
    expect(describeChatError(new Error("GENIE_ERROR: Genie hit a snag."))?.kind).toBe("error");
  });

  it("recognises a dropped connection, and says nothing when nothing failed", () => {
    expect(describeChatError(new TypeError("Failed to fetch"))?.kind).toBe("offline");
    expect(describeChatError(undefined)).toBeNull();
  });
});
