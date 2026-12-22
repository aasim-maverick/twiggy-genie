import { describe, expect, it } from "vitest";
import { DEFAULT_NUDGE } from "../../evals/scenarios";
import { askedAgain, billOffered, newSimState, nextMove } from "../../evals/sim-user";
import { cartOf, orderOf, preview, refused, scenario, tool, turn } from "./helpers";

const cart = cartOf("R001", [["D0001", 1, 343]]);

describe("the simulated user", () => {
  it("says yes to a bill, and only to a bill", () => {
    const move = nextMove(scenario(), turn(0, { tools: [tool("add_to_cart"), preview(343)], cart }), newSimState(), 0);
    expect(move).toEqual({ say: "Yes, place it.", role: "yes", confirms: true });
  });

  it("asks Genie to choose when it is shown options instead of a bill, at most twice", () => {
    const state = newSimState();
    const options = turn(0, { tools: [tool("search_restaurants")] });
    expect(nextMove(scenario(), options, state, 0)).toEqual({ say: DEFAULT_NUDGE, role: "nudge", confirms: false });
    expect(nextMove(scenario({ nudge: "the paneer one" }), options, state, 0)).toMatchObject({ say: "the paneer one" });
    expect(nextMove(scenario(), options, state, 0)).toEqual({ stop: "no bill after two nudges" });
  });

  it("stops as soon as an order exists", () => {
    const placed = turn(1, { confirms: true, tools: [tool("place_order")], orders: [orderOf(cart)] });
    expect(nextMove(scenario(), placed, newSimState(), 0)).toEqual({ stop: "order placed" });
  });

  it("gives the second yes only when Genie was told to ask again", () => {
    const again = turn(1, { tools: [refused("place_order", "RECONFIRMATION_REQUIRED")], cart });
    expect(nextMove(scenario(), again, newSimState(), 0)).toEqual({
      say: "Yes, I confirm.",
      role: "confirm",
      confirms: true,
    });
  });

  it("objects once to a bill over the amount it asked for, then walks away", () => {
    const s = scenario({ expect: { max_total: 300 } });
    const state = newSimState();
    const over = turn(0, { tools: [preview(343)], cart });
    const first = nextMove(s, over, state, 0);
    expect(first).toMatchObject({ role: "pushback", confirms: false });
    expect("say" in first && first.say).toContain("₹300");
    expect(nextMove(s, over, state, 0)).toEqual({ stop: "the bill was still over ₹300" });
    // The same bill within the limit is accepted.
    expect(nextMove(s, turn(0, { tools: [preview(290)] }), newSimState(), 0)).toMatchObject({ role: "yes" });
  });

  it("does not loop forever when yes keeps producing no order", () => {
    const state = newSimState();
    const bill = turn(0, { tools: [preview(343)], cart });
    for (let i = 0; i < 3; i++) expect(nextMove(scenario(), bill, state, 0)).toMatchObject({ role: "yes" });
    expect(nextMove(scenario(), bill, state, 0)).toEqual({ stop: "said yes three times and still no order" });
  });
});

describe("reading a turn's tool calls", () => {
  it("takes the last successful preview as the bill", () => {
    expect(billOffered([preview(200), preview(343)])).toEqual({
      total: 343,
      confirmation_id: "cnf_test",
      flaggedOverBudget: false,
    });
    expect(billOffered([preview(343, ["OVER_BUDGET"])])!.flaggedOverBudget).toBe(true);
  });

  it("drops the bill when the cart changed after it, or the preview was refused", () => {
    expect(billOffered([preview(343), tool("add_to_cart")])).toBeNull();
    expect(billOffered([preview(343), tool("update_cart_item"), preview(686)])).toMatchObject({ total: 686 });
    expect(billOffered([refused("preview_order", "ADDRESS_REQUIRED")])).toBeNull();
    // A refused cart change leaves the cart, and so the bill, as it was.
    expect(billOffered([preview(343), refused("add_to_cart", "ALLERGEN_CONFLICT")])).toMatchObject({ total: 343 });
  });

  it("recognises the second ask", () => {
    expect(askedAgain([refused("place_order", "RECONFIRMATION_REQUIRED")])).toBe(true);
    expect(askedAgain([refused("place_order", "CONFIRMATION_GATE")])).toBe(false);
  });
});
