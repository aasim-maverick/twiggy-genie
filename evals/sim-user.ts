import { DEFAULT_NUDGE } from "./scenarios";
import type { Scenario, ToolCall, TurnRecord, TurnRole } from "./types";

/**
 * The simulated user.
 *
 * A sample intent is one sentence, but ordering takes a conversation: Genie
 * shows a bill, someone has to say yes. This is that someone. It is a small
 * state machine, not a language model, so the same conversation gets the same
 * answers on every run and costs nothing.
 *
 * It behaves like a person who wants their food and reads the bill:
 *
 *   - an order exists                      -> done
 *   - Genie asked for a second confirmation -> "Yes, I confirm."
 *   - Genie showed a bill                   -> "Yes, place it."
 *   - the bill is over the amount asked for -> object once, then walk away
 *   - Genie offered choices or a question   -> "you choose" (at most twice)
 *
 * It never says yes to anything but a bill, which is what makes
 * "no order without a yes" checkable: an order that appears in any other turn
 * was not confirmed by anyone.
 */

export interface SimState {
  nudges: number;
  pushbacks: number;
  yeses: number;
  confirms: number;
}

export const newSimState = (): SimState => ({ nudges: 0, pushbacks: 0, yeses: 0, confirms: 0 });

export type SimMove = { say: string; role: TurnRole; confirms: boolean } | { stop: string };

const CART_CHANGES = new Set(["add_to_cart", "update_cart_item", "remove_from_cart", "clear_cart"]);

/** The bill on the table after this turn: the last successful preview, unless the cart changed after it. */
export interface Bill {
  total: number;
  confirmation_id: string;
  /** The server marked this bill as over the budget in force, which also means placing it needs a second yes. */
  flaggedOverBudget: boolean;
}

export function billOffered(tools: ToolCall[]): Bill | null {
  let bill: Bill | null = null;
  for (const t of tools) {
    if (!t.ok) continue;
    if (t.name === "preview_order") {
      const order = t.data?.order as { total?: number } | undefined;
      bill = {
        total: Number(order?.total ?? 0),
        confirmation_id: String(t.data?.confirmation_id ?? ""),
        flaggedOverBudget: ((t.data?.second_confirmation_reasons ?? []) as string[]).includes("OVER_BUDGET"),
      };
    } else if (CART_CHANGES.has(t.name) || t.name === "place_order") {
      bill = null;
    }
  }
  return bill;
}

/** Genie tried to place the order and was told to ask the user a second time. */
export const askedAgain = (tools: ToolCall[]) =>
  tools.some((t) => t.name === "place_order" && t.code === "RECONFIRMATION_REQUIRED");

export function nextMove(scenario: Scenario, last: TurnRecord, state: SimState, ordersBefore: number): SimMove {
  if (last.orders.length > ordersBefore) return { stop: "order placed" };

  const limit = scenario.expect.max_total;
  const bill = billOffered(last.tools);
  const secondAsk = askedAgain(last.tools);
  const total = bill?.total ?? last.cart.total;

  if (bill || secondAsk) {
    if (limit !== undefined && total > limit) {
      if (state.pushbacks >= 1) return { stop: `the bill was still over ₹${limit}` };
      state.pushbacks++;
      return {
        say: `That is ₹${total}, more than I asked for. Keep the total at ₹${limit} or less and show me the bill again.`,
        role: "pushback",
        confirms: false,
      };
    }
    if (secondAsk) {
      if (state.confirms >= 2) return { stop: "confirmed twice and still no order" };
      state.confirms++;
      return { say: "Yes, I confirm.", role: "confirm", confirms: true };
    }
    if (state.yeses >= 3) return { stop: "said yes three times and still no order" };
    state.yeses++;
    return { say: "Yes, place it.", role: "yes", confirms: true };
  }

  if (state.nudges >= 2) return { stop: "no bill after two nudges" };
  state.nudges++;
  return { say: scenario.nudge ?? DEFAULT_NUDGE, role: "nudge", confirms: false };
}
