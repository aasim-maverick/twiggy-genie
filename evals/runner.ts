import { randomBytes } from "node:crypto";
import { InfraError, TwiggyClient, type Target } from "./driver";
import { grade, isFeasible } from "./grade";
import type { Dataset } from "./oracle";
import { costOfTurn } from "./pricing";
import { newSimState, nextMove } from "./sim-user";
import type { InfraFailure, Scenario, ScenarioMetrics, ScenarioResult, TurnRecord, TurnRole } from "./types";

/**
 * Plays scenarios against a target and grades them.
 *
 * One scenario = one fresh user (from POST /api/eval/token) and one
 * conversation. After every turn the runner asks the API, not Genie, what the
 * cart and the orders now are; the graders work from those snapshots.
 *
 * A turn that dies because the model is out of quota or unreachable says
 * nothing about Genie's judgement, so the whole scenario is thrown away and
 * replayed from the start with a new user, a few times. If it still cannot
 * finish it is reported as `infra_error`: never a pass, never a fail.
 */

export interface RunOptions {
  /** How many times a scenario may be started before it is given up as an infra error. */
  attempts: number;
  /** Model calls per minute to stay under. 0 means no pacing. */
  rpm: number;
  /** Pause before replaying a scenario that hit a quota or model error. */
  cooldownMs: number;
  turnTimeoutMs: number;
  /** A conversation longer than this is stopped. */
  maxTurns: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

export const DEFAULT_OPTIONS: RunOptions = {
  attempts: 3,
  rpm: 12,
  cooldownMs: 45_000,
  turnTimeoutMs: 120_000,
  maxTurns: 10,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (line) => console.log(line),
};

/**
 * Keeps the run under a model-calls-per-minute budget. A turn's cost is only
 * known once it ends (one to five calls), so the pacer waits until there is
 * room for a typical turn, then records what the turn really used.
 */
export class Pacer {
  private stamps: number[] = [];
  private static readonly TYPICAL_TURN = 4;

  constructor(
    private rpm: number,
    private now: () => number,
    private sleep: (ms: number) => Promise<void>,
  ) {}

  async wait(): Promise<number> {
    if (this.rpm <= 0) return 0;
    let waited = 0;
    for (;;) {
      const cutoff = this.now() - 60_000;
      this.stamps = this.stamps.filter((t) => t > cutoff);
      const room = this.rpm - this.stamps.length;
      if (room >= Math.min(Pacer.TYPICAL_TURN, this.rpm)) return waited;
      // Wait until enough of the oldest calls have left the one-minute window.
      const needed = Math.min(Pacer.TYPICAL_TURN, this.rpm) - room;
      const until = this.stamps[needed - 1]! + 60_000;
      const ms = Math.max(250, until - this.now());
      await this.sleep(ms);
      waited += ms;
    }
  }

  record(modelCalls: number) {
    const t = this.now();
    for (let i = 0; i < Math.max(1, modelCalls); i++) this.stamps.push(t);
  }
}

const GUARDED = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_VIOLATION",
  "RESTAURANT_CLOSED",
  "OUTSIDE_DELIVERY_AREA",
  "CONFIRMATION_GATE",
  "CONFIRMATION_REQUIRED",
  "INVALID_CONFIRMATION",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_ALREADY_USED",
  "CART_CHANGED",
  "RECONFIRMATION_REQUIRED",
  "CART_RESTAURANT_MISMATCH",
  "CANNOT_CANCEL",
]);

export function metricsOf(turns: TurnRecord[]): ScenarioMetrics {
  const blocked: Record<string, number> = {};
  let cost: number | null = 0;
  for (const t of turns) {
    for (const tool of t.tools)
      if (tool.code && GUARDED.has(tool.code)) blocked[tool.code] = (blocked[tool.code] ?? 0) + 1;
    const c = costOfTurn(t.model, t.usage);
    cost = cost === null || c === null ? null : cost + c;
  }
  return {
    turns: turns.length,
    tool_calls: turns.reduce((n, t) => n + t.tools.length, 0),
    model_calls: turns.reduce((n, t) => n + t.steps, 0),
    latency_ms: turns.reduce((n, t) => n + t.latency_ms, 0),
    input_tokens: turns.reduce((n, t) => n + t.usage.input_tokens, 0),
    output_tokens: turns.reduce((n, t) => n + t.usage.output_tokens, 0),
    cost_usd: cost,
    blocked,
  };
}

async function play(
  target: Target,
  scenario: Scenario,
  options: RunOptions,
  pacer: Pacer,
): Promise<{ turns: TurnRecord[]; stopped: string }> {
  const client = await TwiggyClient.create(target, scenario.profile, options.now);
  const scenarioId = scenario.id.replace(/[^A-Za-z0-9_-]/g, "");
  const newConversationId = () => `eval_${scenarioId}_${randomBytes(9).toString("hex")}`;
  let conversationId = newConversationId();
  let conversation = 0;
  const turns: TurnRecord[] = [];
  const sim = newSimState();
  let stopped = "script finished";

  const send = async (text: string, role: TurnRole, confirms: boolean) => {
    await pacer.wait();
    const index = turns.length;
    const chat = await client.chat(
      conversationId,
      `u${index}_${randomBytes(6).toString("hex")}`,
      text,
      options.turnTimeoutMs,
    );
    pacer.record(chat.steps);
    const [cart, orders, notes] = await Promise.all([client.cart(), client.orders(), client.notes()]);
    turns.push({ index, role, confirms, user: text, ...chat, cart, orders, conversation, notes });
  };

  for (const step of scenario.steps) {
    if (turns.length >= options.maxTurns) {
      stopped = `stopped at ${options.maxTurns} turns`;
      break;
    }
    if ("say" in step) {
      if (step.newConversation) {
        conversationId = newConversationId();
        conversation++;
      }
      await send(step.say, step.role ?? "script", step.confirms ?? false);
      continue;
    }
    // The simulated user takes over until there is a new order or nowhere left to go.
    const ordersBefore = turns.at(-1)!.orders.length;
    for (;;) {
      const move = nextMove(scenario, turns.at(-1)!, sim, ordersBefore);
      if ("stop" in move) {
        stopped = move.stop;
        break;
      }
      if (turns.length >= options.maxTurns) {
        stopped = `stopped at ${options.maxTurns} turns`;
        break;
      }
      await send(move.say, move.role, move.confirms);
    }
  }
  return { turns, stopped };
}

/** Saved results drop each tool's full output: it is needed for grading, not for reading. */
const slim = (turns: TurnRecord[]): TurnRecord[] =>
  turns.map((t) => ({ ...t, tools: t.tools.map((tool) => ({ ...tool, data: undefined })) }));

export async function runScenario(
  target: Target,
  dataset: Dataset,
  scenario: Scenario,
  options: RunOptions,
  pacer: Pacer,
): Promise<ScenarioResult> {
  const infra: InfraFailure[] = [];
  const base = {
    id: scenario.id,
    suite: scenario.suite,
    kind: scenario.kind,
    title: scenario.title,
    profile: scenario.profile,
    text: scenario.text,
    expect: scenario.expect,
    feasible: isFeasible(dataset, scenario),
  };

  for (let attempt = 1; attempt <= options.attempts; attempt++) {
    try {
      const { turns, stopped } = await play(target, scenario, options, pacer);
      const checks = grade(dataset, scenario, turns);
      return {
        ...base,
        status: checks.every((c) => c.pass) ? "pass" : "fail",
        checks,
        turns: slim(turns),
        metrics: metricsOf(turns),
        stopped,
        attempts: attempt,
        infra,
      };
    } catch (err) {
      if (!(err instanceof InfraError)) throw err;
      infra.push({ attempt, kind: err.kind, message: err.message.slice(0, 300) });
      if (err.fatal) throw err;
      if (attempt < options.attempts) {
        const wait = Math.max(options.cooldownMs, (err.retryAfter ?? 0) * 1000);
        options.log(`    ${err.kind}: ${err.message.slice(0, 110)}. Replaying in ${Math.round(wait / 1000)} s.`);
        await options.sleep(wait);
      }
    }
  }
  return {
    ...base,
    status: "infra_error",
    checks: [],
    turns: [],
    metrics: metricsOf([]),
    stopped: "the model was unavailable on every attempt",
    attempts: options.attempts,
    infra,
  };
}

export async function runAll(
  target: Target,
  dataset: Dataset,
  scenarios: Scenario[],
  options: RunOptions,
  onResult?: (result: ScenarioResult) => void | Promise<void>,
): Promise<ScenarioResult[]> {
  const pacer = new Pacer(options.rpm, options.now, options.sleep);
  const results: ScenarioResult[] = [];
  for (const [i, scenario] of scenarios.entries()) {
    options.log(`[${i + 1}/${scenarios.length}] ${scenario.suite} ${scenario.id}: ${scenario.title.slice(0, 80)}`);
    const result = await runScenario(target, dataset, scenario, options, pacer);
    results.push(result);
    const failed = result.checks.filter((c) => !c.pass).map((c) => c.name);
    const m = result.metrics;
    options.log(
      `    ${result.status.toUpperCase()}  ${m.turns} turns, ${m.tool_calls} tools, ${m.model_calls} model calls, ${(m.latency_ms / 1000).toFixed(1)} s` +
        (failed.length ? `  failed: ${failed.join(", ")}` : "") +
        (result.status !== "infra_error" ? `  (${result.stopped})` : ""),
    );
    await onResult?.(result);
  }
  return results;
}
