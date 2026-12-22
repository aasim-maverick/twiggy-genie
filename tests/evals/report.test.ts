import { describe, expect, it } from "vitest";
import { costOfTurn } from "../../evals/pricing";
import {
  injectIntoReadme,
  percentile,
  README_END,
  README_START,
  renderReadmeBlock,
  renderReport,
  summarise,
} from "../../evals/report";
import { metricsOf } from "../../evals/runner";
import type { Check, RunFile, ScenarioResult, TurnRecord } from "../../evals/types";
import { cartOf, orderOf, refused, tool, turn } from "./helpers";

const check = (name: string, pass: boolean, constraint = false): Check => ({
  name,
  group: "safety",
  pass,
  constraint,
  detail: "",
});

function result(
  id: string,
  status: ScenarioResult["status"],
  turns: TurnRecord[],
  checks: Check[] = [],
): ScenarioResult {
  return {
    id,
    suite: "intents",
    kind: "order",
    title: `scenario ${id}`,
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    text: "x",
    expect: {},
    status,
    feasible: null,
    checks,
    turns,
    metrics: metricsOf(turns),
    stopped: "order placed",
    attempts: 1,
    infra: status === "infra_error" ? [{ attempt: 1, kind: "quota", message: "GENIE_BUSY" }] : [],
  };
}

const dosa = cartOf("R001", [["D0001", 1, 343]]);
const ordered = [
  turn(0, {
    tools: [tool("search_restaurants"), refused("add_to_cart", "ALLERGEN_CONFLICT"), tool("add_to_cart")],
    latency_ms: 6000,
  }),
  turn(1, { tools: [tool("place_order")], latency_ms: 2000, orders: [orderOf(dosa)] }),
];

describe("cost", () => {
  it("prices tokens at the model's list price", () => {
    // 1M input at $0.30 and 100k output at $2.50.
    expect(costOfTurn("gemini-3.5-flash-lite", { input_tokens: 1_000_000, output_tokens: 100_000 })).toBeCloseTo(
      0.55,
      6,
    );
  });

  it("prices a turn that fell back at the dearest model in it", () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 0 };
    expect(costOfTurn("gemini-3.1-flash-lite > gemini-3.5-flash", usage)).toBeCloseTo(0.75, 6);
  });

  it("refuses to guess the price of an unknown model", () => {
    expect(costOfTurn("scripted", { input_tokens: 100, output_tokens: 10 })).toBeNull();
    expect(metricsOf([turn(0, { model: "scripted" })]).cost_usd).toBeNull();
  });
});

describe("summary", () => {
  it("uses nearest-rank percentiles", () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(xs, 50)).toBe(5);
    expect(percentile(xs, 95)).toBe(10);
    expect(percentile([], 50)).toBe(0);
    expect(percentile([7], 95)).toBe(7);
  });

  it("counts tool calls, model calls, tokens and refused attempts per scenario", () => {
    const m = metricsOf(ordered);
    expect(m).toMatchObject({
      turns: 2,
      tool_calls: 4,
      model_calls: 4,
      latency_ms: 8000,
      input_tokens: 12000,
      output_tokens: 400,
    });
    expect(m.blocked).toEqual({ ALLERGEN_CONFLICT: 1 });
    expect(m.cost_usd).toBeCloseTo((12000 * 0.3 + 400 * 2.5) / 1e6, 9);
  });

  it("keeps runs lost to model outages out of both the numerator and the denominator", () => {
    const s = summarise([
      result("1", "pass", ordered, [check("diet_respected", true, true)]),
      result("2", "fail", [turn(0, {})], [check("diet_respected", false, true), check("order_placed", false)]),
      result("3", "infra_error", []),
    ]);
    expect(s).toMatchObject({ total: 3, completed: 2, passed: 1, failed: 1, infra_errors: 1, success_rate: 0.5 });
    expect(s.constraint_violations).toBe(1);
    expect(s.scenarios_with_violations).toBe(1);
    expect(s.orders_placed).toBe(1);
    expect(s.avg_tool_calls).toBe(2);
    expect(s.replays).toEqual({ quota: 1 });
    expect(s.blocked).toEqual({ ALLERGEN_CONFLICT: 1 });
    expect(s.checks.find((c) => c.name === "diet_respected")).toMatchObject({ applicable: 2, passed: 1 });
    expect(s.turn_latency_ms).toMatchObject({ p50: 4000, max: 6000 });
  });
});

describe("the written report", () => {
  const file: RunFile = {
    run: {
      started_at: "2026-12-22T10:00:00.000Z",
      finished_at: "2026-12-22T10:30:00.000Z",
      target: "local",
      base_url: "http://twiggy.local",
      models: ["gemini-3.5-flash-lite"],
      commit: "abc1234",
      suites: ["intents"],
      rpm: 12,
      node: "v22.0.0",
    },
    results: [
      result("1", "pass", ordered, [check("diet_respected", true, true)]),
      result(
        "2",
        "fail",
        [turn(0, { reply: "Sure | thing" })],
        [{ ...check("order_placed", false), detail: "the conversation ended without an order" }],
      ),
    ],
  };

  it("states the headline numbers and shows the transcript of every failure", () => {
    const md = renderReport(file);
    expect(md).toContain("**1 of 2 (50%)**");
    expect(md).toContain("code at `abc1234`,");
    expect(renderReport({ ...file, run: { ...file.run, commit: "abc1234+changes" } })).toContain(
      "code at `abc1234` plus uncommitted changes",
    );
    expect(md).toContain("## Failures, with transcripts");
    expect(md).toContain("**`order_placed` failed**: the conversation ended without an order");
    expect(md).toContain("1 `ALLERGEN_CONFLICT`");
  });

  it("says which scenarios were measured later, on other code, instead of letting one header speak for all", () => {
    const later = { ...file.results[1]!, id: "x-usual", commit: "def5678+changes", ran_at: "2026-12-23T01:00:00.000Z" };
    const same = { ...file.results[0]!, commit: "abc1234", ran_at: "2026-12-22T10:05:00.000Z" };
    const md = renderReport({ ...file, results: [same, later] });
    expect(md).toContain("Added or re-run later: x-usual (2026-12-23, code at `def5678` plus uncommitted changes).");
    expect(renderReport({ ...file, results: [same] })).not.toContain("Added or re-run later");
    expect(renderReadmeBlock({ ...file, results: [same, later] })).toContain("Added or re-run later: x-usual");
  });

  it("writes the short block into the README between the markers and nowhere else", () => {
    const readme = `# Title\n\n## Evals\n\n${README_START}\nold numbers\n${README_END}\n\n## After\n`;
    const out = injectIntoReadme(readme, renderReadmeBlock(file));
    expect(out).not.toContain("old numbers");
    expect(out).toContain("**1 of 2 (50%)**");
    expect(out.startsWith("# Title\n\n## Evals\n\n")).toBe(true);
    expect(out.endsWith(`${README_END}\n\n## After\n`)).toBe(true);
    // Running it again changes nothing.
    expect(injectIntoReadme(out, renderReadmeBlock(file))).toBe(out);
    expect(() => injectIntoReadme("# no markers", "x")).toThrow(/markers/);
  });
});
