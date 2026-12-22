/**
 * What the tokens would cost on a paid key.
 *
 * Prices are US dollars per million tokens, standard tier, copied from Google's
 * pricing page (https://aistudio.google.com/docs/pricing) on 2026-12-22. Output
 * prices include thinking tokens, and so do the output counts we record.
 *
 * The project itself runs on the free tier, where these same tokens are billed
 * at zero. The figure is reported so a reader can judge what running Genie
 * would cost, not because anything was spent.
 */

export interface Price {
  input: number;
  output: number;
}

export const PRICES_AS_OF = "2026-12-22";

export const PRICES: Record<string, Price> = {
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  // The API serves `gemini-3.5-flash` as 3.6 Flash. Price valid through 2026-12-31; it doubles on 2027-01-01.
  "gemini-3.5-flash": { input: 0.75, output: 3.75 },
  "gemini-3.6-flash": { input: 0.75, output: 3.75 },
  "gemini-3.8-flash": { input: 0.75, output: 3.75 },
};

/**
 * Cost of one turn. `model` is what the turn's metadata reports: one id, or
 * several joined by " > " when the fallback chain was used. The token counts
 * are per turn, not per model, so a mixed turn is priced at the dearest model
 * in it: an upper bound, never an underestimate. Null when a model is unknown.
 */
export function costOfTurn(model: string, usage: { input_tokens: number; output_tokens: number }): number | null {
  const prices = model.split(">").map((id) => PRICES[id.trim()]);
  if (prices.some((p) => p === undefined)) return null;
  const known = prices as Price[];
  const input = Math.max(...known.map((p) => p.input));
  const output = Math.max(...known.map((p) => p.output));
  return (usage.input_tokens * input + usage.output_tokens * output) / 1_000_000;
}
