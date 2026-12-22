/**
 * Talk to Genie from the terminal, on a throwaway in-memory database.
 *
 *   pnpm genie "order something spicy under 300, no peanuts" "yes"
 *   pnpm genie --diet veg --allergens peanut,dairy --city Pune --budget 400 "paneer biryani for two"
 *
 * Each quoted argument is one user turn of the same conversation. For every
 * turn it prints what the policy decided, each tool call, Genie's reply, and
 * the time and tokens it took. Needs GEMINI_API_KEY. Touches no real data.
 */
import { runTurn } from "@/agent/genie";
import { genieModelIds } from "@/agent/model";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { seedCatalogue } from "@/db/seed";
import { createEvalUser } from "@/services/auth";

function parseArgs(argv: string[]) {
  const profile: Record<string, unknown> = { diet: "nonveg", allergens: [], city: "Bengaluru" };
  const turns: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--diet") profile.diet = argv[++i];
    else if (a === "--city") profile.city = argv[++i];
    else if (a === "--budget") profile.budget = Number(argv[++i]);
    else if (a === "--allergens") profile.allergens = (argv[++i] ?? "").split(",").filter(Boolean);
    else turns.push(a);
  }
  return { profile, turns };
}

async function main() {
  const { profile, turns } = parseArgs(process.argv.slice(2));
  if (turns.length === 0) {
    console.log(
      'Usage: pnpm genie [--diet veg] [--allergens peanut] [--city Pune] [--budget 400] "first message" "second message" ...',
    );
    return;
  }

  const handle = await createDb({ url: null, pgliteDir: "memory" });
  await runMigrations(handle);
  await seedCatalogue(handle.db);
  const { user } = await createEvalUser(handle.db, profile);

  console.log(`models: ${genieModelIds().join(" > ")}   profile: ${JSON.stringify(profile)}\n`);
  const conversationId = `cli_${Date.now()}`;
  let n = 0;
  for (const text of turns) {
    console.log(`\x1b[1m\x1b[36mYou:\x1b[0m ${text}`);
    const result = await runTurn({ db: handle.db }, user.id, {
      conversationId,
      messageId: `u_${Date.now()}_${n++}`,
      text,
    });
    console.log(`\x1b[2m  policy: ${result.plan.mode} (${result.plan.code})  ${result.plan.reason}\x1b[0m`);
    for (const t of result.tools) {
      console.log(
        `\x1b[2m  tool: ${t.name}(${JSON.stringify(t.input)})\n        -> ${(t.output?.summary ?? "(no output)").slice(0, 220)}\x1b[0m`,
      );
    }
    console.log(`\x1b[1m\x1b[33mGenie:\x1b[0m ${result.text}`);
    const m = result.metadata;
    console.log(
      `\x1b[2m  ${m.duration_ms} ms, ${m.steps} model call(s), ${m.usage?.input_tokens ?? "?"} in / ${m.usage?.output_tokens ?? "?"} out tokens, answered by ${m.model}\x1b[0m\n`,
    );
  }
  await handle.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
