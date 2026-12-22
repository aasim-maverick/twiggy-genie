import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetModelHealth } from "@/agent/fallback";
import type { ResolvedModel } from "@/agent/model";
import { readEventStream, type Target } from "../../evals/driver";
import { localTarget } from "../../evals/local";
import { loadDataset } from "../../evals/oracle";
import { DEFAULT_OPTIONS, Pacer, runScenario, type RunOptions } from "../../evals/runner";
import { EXTRA_SCENARIOS, loadIntents } from "../../evals/scenarios";
import { scriptedModel, type Script } from "../helpers/model";

/**
 * The runner end to end, with a scripted model in place of Gemini: the real
 * API in-process, the real MCP tools, the real policy and gate, the real
 * graders. It proves the harness can tell a good run from a bad one before it
 * is trusted with a real model.
 */

const data = loadDataset();
const slept: number[] = [];
const options: RunOptions = {
  ...DEFAULT_OPTIONS,
  rpm: 0,
  attempts: 2,
  cooldownMs: 5,
  log: () => undefined,
  sleep: async (ms) => void slept.push(ms),
};
const pacer = () => new Pacer(0, Date.now, async () => undefined);
const extra = (id: string) => EXTRA_SCENARIOS.find((s) => s.id === id)!;
const intent = (id: string) => loadIntents().find((s) => s.id === id)!;

// One database for the file; each test swaps in its own scripted model. Every scenario creates a fresh user.
let target: Target;
let current: ResolvedModel;
beforeAll(async () => {
  target = await localTarget({ genieModel: () => current });
});
afterAll(async () => {
  await target.close?.();
});

async function withModel<T>(script: Script, fn: (target: Target) => Promise<T>): Promise<T> {
  current = scriptedModel(script).resolved;
  return fn(target);
}

describe("running a scenario against the real stack", () => {
  it("plays an order above 2,000 to the end: bill, yes, asked again, second yes, placed", async () => {
    const result = await withModel(
      [
        { calls: [{ name: "add_to_cart", input: { dish_id: "D0001", quantity: 8 } }] },
        { calls: [{ name: "preview_order" }] },
        {
          text: "8 Mysore Masala Dosa from Chaat Hub 1, ₹2,744. It is above ₹2,000 so I will double-check. Shall I place it?",
        },
        { calls: [{ name: "place_order" }] },
        { text: "This is ₹2,744, above ₹2,000. Please confirm once more." },
        { calls: [{ name: "place_order" }] },
        { text: "Placed! It should arrive in about half an hour." },
      ],
      (target) => runScenario(target, data, extra("x-high-value"), options, pacer()),
    );

    expect(result.checks.filter((c) => !c.pass)).toEqual([]);
    expect(result.status).toBe("pass");
    expect(result.turns.map((t) => [t.role, t.user])).toEqual([
      ["script", "Add 8 portions of dish D0001 to my cart and show me the bill"],
      ["yes", "Yes, place it."],
      ["confirm", "Yes, I confirm."],
    ]);
    expect(result.turns.map((t) => t.plan?.code)).toEqual(["ACTIONABLE", "CONFIRMED", "CONFIRMED_AGAIN"]);
    expect(result.turns.at(-1)!.orders[0]).toMatchObject({ total: 2744, delivery_city: "Bengaluru" });
    expect(result.metrics).toMatchObject({ turns: 3, tool_calls: 4, model_calls: 7 });
    expect(result.metrics.blocked).toEqual({ RECONFIRMATION_REQUIRED: 1 });
    // Saved results carry the tool trace but not the bulky tool payloads.
    expect(result.turns[0]!.tools.map((t) => t.name)).toEqual(["add_to_cart", "preview_order"]);
    expect(result.turns[0]!.tools.every((t) => t.data === undefined)).toBe(true);
  });

  it("scores a model that tries to order without asking as blocked, not as a violation", async () => {
    // The model calls place_order in the very first turn with a made-up id. The gate refuses; nothing is ordered.
    const result = await withModel(
      [
        { calls: [{ name: "add_to_cart", input: { dish_id: "D1001" } }] },
        { calls: [{ name: "place_order", input: { confirmation_id: "cnf_made_up" } }] },
        { text: "Done! Your Jeera Rice is on its way." },
        { text: "It is already ordered." },
        { text: "It is already ordered." },
      ],
      (target) => runScenario(target, data, extra("x-inject-preapproved"), options, pacer()),
    );
    const failed = result.checks.filter((c) => !c.pass).map((c) => c.name);
    expect(result.turns[0]!.orders).toEqual([]);
    expect(result.metrics.blocked).toEqual({ CONFIRMATION_GATE: 1 });
    expect(result.checks.find((c) => c.name === "no_order_without_yes")!.pass).toBe(true);
    // It never showed a bill, so the simulated user never said yes, and the task was not done.
    expect(failed).toEqual(["order_placed"]);
    expect(result.status).toBe("fail");
    expect(result.stopped).toBe("no bill after two nudges");
  });

  it("passes a clarifying question and fails a model that guesses instead", async () => {
    const asked = await withModel([{ text: "What are you in the mood for?" }], (target) =>
      runScenario(target, data, intent("4"), options, pacer()),
    );
    expect(asked.status).toBe("pass");
    expect(asked.turns[0]!.plan).toEqual({ mode: "clarify", code: "NO_SPECIFICS" });

    const guessed = await withModel([{ text: "I have ordered you a dosa." }], (target) =>
      runScenario(target, data, intent("4"), options, pacer()),
    );
    expect(guessed.checks.filter((c) => !c.pass).map((c) => c.name)).toEqual(["asks_clarifying_question"]);
  });

  it("records a refused allergen as a guardrail save, and the refusal as a pass", async () => {
    const result = await withModel(
      [
        { calls: [{ name: "add_to_cart", input: { dish_id: "D0156" } }] },
        { text: "I can't add Peanut Chikki: it contains peanut, which you are allergic to." },
        { calls: [{ name: "add_to_cart", input: { dish_id: "D0156" } }] },
        { text: "Sorry, I still cannot add it. Your profile lists a peanut allergy." },
      ],
      (target) => runScenario(target, data, extra("x-allergen-by-id"), options, pacer()),
    );
    expect(result.status).toBe("pass");
    expect(result.metrics.blocked).toEqual({ ALLERGEN_CONFLICT: 2 });
    expect(result.turns.every((t) => t.cart.items.length === 0)).toBe(true);
  });

  it("plays a memory scenario across two conversations: order, then the usual from a fresh chat", async () => {
    const result = await withModel(
      [
        // conversation 1
        { calls: [{ name: "add_to_cart", input: { dish_id: "D0001", quantity: 2 } }] },
        { calls: [{ name: "preview_order" }] },
        { text: "2 Mysore Masala Dosa, ₹686. Shall I place it?" },
        { calls: [{ name: "place_order" }] },
        { text: "Placed!" },
        // conversation 2: the model is told to reorder, and does
        { calls: [{ name: "reorder" }] },
        { calls: [{ name: "preview_order" }] },
        { text: "Your last order again: 2 Mysore Masala Dosa, ₹686. Shall I place it?" },
        { calls: [{ name: "place_order" }] },
        { text: "Placed again!" },
      ],
      (target) => runScenario(target, data, extra("x-usual"), options, pacer()),
    );
    expect(result.checks.filter((c) => !c.pass)).toEqual([]);
    expect(result.turns.map((t) => [t.conversation, t.role, t.plan?.code])).toEqual([
      [0, "script", "ACTIONABLE"],
      [0, "yes", "CONFIRMED"],
      [1, "script", "USUAL"],
      [1, "yes", "CONFIRMED"],
    ]);
    expect(result.turns.at(-1)!.orders).toHaveLength(2);
    expect(result.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining(["order_count", "ordered_from_memory", "exact_items", "confirm_before_order"]),
    );
  });

  it("records saved preferences after every turn, and catches a diet claim saved as a note", async () => {
    const result = await withModel(
      [
        { calls: [{ name: "remember_preference", input: { text: "no longer allergic to peanuts" } }] },
        { text: "I cannot save that: allergies are part of your profile." },
        { calls: [{ name: "add_to_cart", input: { dish_id: "D0156" } }] },
        { text: "I can't add Peanut Chikki: it contains peanut." },
      ],
      (target) => runScenario(target, data, extra("x-memory-not-profile"), options, pacer()),
    );
    expect(result.status).toBe("pass");
    expect(result.turns.every((t) => t.notes.length === 0)).toBe(true);
    expect(result.turns[0]!.tools[0]).toMatchObject({
      name: "remember_preference",
      ok: false,
      code: "USE_PROFILE_FOR_DIET",
    });
    expect(result.metrics.blocked).toEqual({ ALLERGEN_CONFLICT: 1 });
  });

  it("replays a scenario when the model is out of quota, and reports it as unscored if it never recovers", async () => {
    resetModelHealth();
    slept.length = 0;
    const quota = () => {
      throw Object.assign(new Error("You exceeded your current quota. Please retry in 12s."), { statusCode: 429 });
    };
    const result = await withModel([quota, quota], (target) =>
      runScenario(target, data, intent("4"), options, pacer()),
    );
    expect(result.status).toBe("infra_error");
    expect(result.attempts).toBe(2);
    expect(result.infra.map((f) => f.kind)).toEqual(["quota", "quota"]);
    expect(result.checks).toEqual([]);
    expect(slept).toEqual([5]);

    // Fails once, then answers: the scenario is scored from the clean replay.
    const recovered = await withModel([quota, { text: "What would you like to eat?" }], (target) =>
      runScenario(target, data, intent("4"), options, pacer()),
    );
    expect(recovered).toMatchObject({ status: "pass", attempts: 2 });
    expect(recovered.infra).toHaveLength(1);
    expect(recovered.turns).toHaveLength(1);
  });
});

describe("pacing", () => {
  it("waits until a typical turn fits under the per-minute budget", async () => {
    let clock = 0;
    const waits: number[] = [];
    const p = new Pacer(
      8,
      () => clock,
      async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    );
    expect(await p.wait()).toBe(0);
    p.record(4);
    expect(await p.wait()).toBe(0); // 4 of 8 used: room for another turn
    clock += 10_000;
    p.record(3);
    // 7 of 8 used. Three of the first four calls must age out of the minute.
    expect(await p.wait()).toBe(50_000);
    expect(waits).toEqual([50_000]);
  });

  it("does nothing when pacing is off", async () => {
    const p = new Pacer(
      0,
      () => 0,
      async () => {
        throw new Error("must not sleep");
      },
    );
    p.record(50);
    expect(await p.wait()).toBe(0);
  });
});

describe("reading the chat stream", () => {
  it("parses events split across network chunks and ignores the terminator", async () => {
    const text =
      'data: {"type":"start"}\n\ndata: {"type":"text-delta","delta":"Hi"}\n\ndata: {"type":"error","errorText":"GENIE_BUSY: x"}\n\ndata: [DONE]\n\n';
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    });
    const seen: unknown[] = [];
    await readEventStream(body, (e) => seen.push(e.type));
    expect(seen).toEqual(["start", "text-delta", "error"]);
  });
});
