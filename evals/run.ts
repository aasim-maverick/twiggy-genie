/**
 * The eval script (M6).
 *
 *   pnpm evals                              all 40 sample intents, app in-process, fresh in-memory database
 *   pnpm evals --url https://twiggy-genie-ashy-beta.vercel.app     against a deployed server (no model key needed here)
 *   pnpm evals --suite intents,extra        add our own extra scenarios
 *   pnpm evals --only 1,5,6                 chosen scenarios
 *   pnpm evals --limit 25                   the first 25
 *   pnpm evals --resume                     keep finished results in the output file, run what is missing or unscored
 *   pnpm evals --rpm 0                      no pacing (for a paid model key)
 *   pnpm evals --report                     rebuild RESULTS.md and the README block from the saved results, run nothing
 *
 * Results go to evals/results/latest.json (every turn, every tool call, every
 * check) and evals/RESULTS.md. With --readme the summary is also written into
 * README.md between its eval markers.
 *
 * In-process runs need GEMINI_API_KEY. Runs against --url use that server's key.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { remoteTarget, type Target } from "./driver";
import { loadDataset } from "./oracle";
import { injectIntoReadme, renderReadmeBlock, renderReport, summarise } from "./report";
import { DEFAULT_OPTIONS, runAll } from "./runner";
import { loadScenarios } from "./scenarios";
import type { RunFile, ScenarioResult } from "./types";

interface Args {
  url: string | null;
  suites: string[];
  only: string[] | null;
  limit: number | null;
  resume: boolean;
  reportOnly: boolean;
  readme: boolean;
  out: string;
  rpm: number;
  attempts: number;
  cooldownSeconds: number;
}

const DEFAULT_OUT = "evals/results/latest.json";

function parseArgs(argv: string[]): Args {
  const args: Args = {
    url: null,
    suites: ["intents"],
    only: null,
    limit: null,
    resume: false,
    reportOnly: false,
    readme: false,
    out: DEFAULT_OUT,
    rpm: DEFAULT_OPTIONS.rpm,
    attempts: DEFAULT_OPTIONS.attempts,
    cooldownSeconds: DEFAULT_OPTIONS.cooldownMs / 1000,
  };
  const list = (v: string | undefined) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--url") args.url = argv[++i] ?? null;
    else if (a === "--suite" || a === "--suites") args.suites = list(argv[++i]);
    else if (a === "--only") args.only = list(argv[++i]);
    else if (a === "--limit") args.limit = Number(argv[++i]);
    else if (a === "--resume") args.resume = true;
    else if (a === "--report") args.reportOnly = true;
    else if (a === "--readme") args.readme = true;
    else if (a === "--out") args.out = argv[++i] ?? args.out;
    else if (a === "--rpm") args.rpm = Number(argv[++i]);
    else if (a === "--attempts") args.attempts = Number(argv[++i]);
    else if (a === "--cooldown") args.cooldownSeconds = Number(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log(
        readFileSync(new URL(import.meta.url), "utf8")
          .split("*/")[0]!
          .replace(/^\/\*\*?/, ""),
      );
      process.exit(0);
    } else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

function gitCommit(): string | null {
  try {
    const hash = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "src"], { encoding: "utf8" }).trim();
    return dirty ? `${hash}+changes` : hash;
  } catch {
    return null;
  }
}

function writeOutputs(file: RunFile, args: Args): string {
  const out = path.resolve(args.out);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(file, null, 1) + "\n");
  // The default output feeds the committed report. A run saved elsewhere gets its report next to it,
  // so trying three scenarios never overwrites the published numbers.
  const report = args.out === DEFAULT_OUT ? path.resolve("evals/RESULTS.md") : out.replace(/\.json$/, "") + ".md";
  writeFileSync(report, renderReport(file));
  if (args.readme) {
    const readme = path.resolve("README.md");
    writeFileSync(readme, injectIntoReadme(readFileSync(readme, "utf8"), renderReadmeBlock(file)));
  }
  return report;
}

/** Scenario order of the suites, so a resumed file reads in the same order as a fresh one. */
function inOrder(results: ScenarioResult[], order: string[]): ScenarioResult[] {
  const rank = (r: ScenarioResult) => {
    const i = order.indexOf(`${r.suite}:${r.id}`);
    return i < 0 ? order.length : i;
  };
  return [...results].sort((a, b) => rank(a) - rank(b));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outPath = path.resolve(args.out);
  const previous: RunFile | null = existsSync(outPath) ? (JSON.parse(readFileSync(outPath, "utf8")) as RunFile) : null;

  if (args.reportOnly) {
    if (!previous) throw new Error(`No results at ${args.out}. Run \`pnpm evals\` first.`);
    const report = writeOutputs(previous, args);
    console.log(
      `Rebuilt ${path.relative(process.cwd(), report)}${args.readme ? " and the README block" : ""} from ${args.out}.`,
    );
    return;
  }

  const dataset = loadDataset();
  const all = loadScenarios(args.suites);
  const order = loadScenarios(["intents", "extra"]).map((s) => `${s.suite}:${s.id}`);
  let scenarios = args.only ? all.filter((s) => args.only!.includes(s.id)) : all;
  if (args.limit !== null) scenarios = scenarios.slice(0, args.limit);

  // --resume keeps every scored result already on disk and runs the rest.
  const kept = new Map<string, ScenarioResult>();
  if (previous && (args.resume || args.only)) {
    for (const r of previous.results) kept.set(`${r.suite}:${r.id}`, r);
  }
  if (args.resume) {
    scenarios = scenarios.filter((s) => {
      const old = kept.get(`${s.suite}:${s.id}`);
      return !old || old.status === "infra_error";
    });
  }
  if (scenarios.length === 0) {
    console.log("Nothing to run.");
    if (previous) writeOutputs(previous, args);
    return;
  }

  let target: Target;
  let models: string[] = [];
  if (args.url) {
    target = remoteTarget(args.url);
  } else {
    // Loaded only here, so a run against --url needs neither the database code nor a model key.
    const [{ localTarget }, { genieModelIds }] = await Promise.all([import("./local"), import("@/agent/model")]);
    if (!process.env.GEMINI_API_KEY?.trim() && !process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) {
      throw new Error("Set GEMINI_API_KEY to run the evals in-process, or pass --url to use a deployed server's key.");
    }
    target = await localTarget();
    models = genieModelIds();
  }

  const started = new Date();
  const commit = gitCommit();
  // A partial rerun (--only, --resume) adds to an earlier run. The file keeps that run's header, and each
  // result carries its own date and commit, so the report can say which scenarios were measured when.
  const merging = previous !== null && kept.size > 0;
  const info = (finished: Date): RunFile["run"] =>
    merging
      ? { ...previous.run, suites: [...new Set([...previous.run.suites, ...scenarios.map((s) => s.suite)])] }
      : fresh(finished);
  const fresh = (finished: Date): RunFile["run"] => ({
    started_at: started.toISOString(),
    finished_at: finished.toISOString(),
    target: target.name,
    base_url: target.baseUrl,
    models,
    commit,
    suites: [...new Set(scenarios.map((s) => s.suite))],
    rpm: args.rpm,
    node: process.version,
  });
  const snapshot = (): RunFile => ({ run: info(new Date()), results: inOrder([...kept.values()], order) });

  console.log(
    `Twiggy Genie evals: ${scenarios.length} scenario(s) against ${args.url ?? "the app in-process"}` +
      `${models.length ? `, models ${models.join(" > ")}` : ""}, ${args.rpm > 0 ? `${args.rpm} model calls/min` : "no pacing"}.\n`,
  );

  try {
    await runAll(
      target,
      dataset,
      scenarios,
      { ...DEFAULT_OPTIONS, rpm: args.rpm, attempts: args.attempts, cooldownMs: args.cooldownSeconds * 1000 },
      (result) => {
        result.ran_at = new Date().toISOString();
        result.commit = commit;
        kept.set(`${result.suite}:${result.id}`, result);
        // Saved after every scenario: a run that is interrupted, or runs out of quota, loses nothing.
        writeOutputs(snapshot(), { ...args, readme: false });
      },
    );
  } finally {
    await target.close?.();
  }

  const file = snapshot();
  if (!models.length && !merging) {
    // Against a deployed server the model is whatever answered there.
    file.run.models = [...new Set(file.results.flatMap((r) => r.turns.map((t) => t.model)))];
  }
  const report = writeOutputs(file, args);

  console.log("");
  for (const suite of file.run.suites) {
    const s = summarise(file.results.filter((r) => r.suite === suite));
    console.log(
      `${suite}: task success ${s.passed}/${s.completed} (${Math.round(s.success_rate * 100)}%), ` +
        `${s.constraint_violations} constraint violations, ${s.avg_tool_calls.toFixed(1)} tool calls avg, ` +
        `turn latency mean ${(s.turn_latency_ms.mean / 1000).toFixed(1)} s (p95 ${(s.turn_latency_ms.p95 / 1000).toFixed(1)} s), ` +
        `${s.cost_usd ? `$${s.cost_usd.per_scenario.toFixed(4)} per scenario at list price` : `${s.tokens.per_scenario} tokens per scenario`}` +
        `${s.infra_errors ? `, ${s.infra_errors} not scored (model unavailable)` : ""}`,
    );
  }
  console.log(`\nFull report: ${path.relative(process.cwd(), report)}   Raw results: ${args.out}`);
  const scored = file.results.filter((r) => r.status !== "infra_error");
  if (scored.some((r) => r.checks.some((c) => c.constraint && !c.pass))) process.exitCode = 2;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
