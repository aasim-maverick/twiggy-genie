import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import type { LanguageModel } from "ai";
import { AppError } from "@/services/errors";
import { withFallback } from "./fallback";

/**
 * Which language models Genie uses.
 *
 * One place, chosen by environment, so models can be swapped without touching
 * the agent. GENIE_MODELS is a comma-separated list tried in order (see
 * fallback.ts); GEMINI_API_KEY (or GOOGLE_GENERATIVE_AI_API_KEY) authenticates.
 */
/**
 * Flash-Lite first: it answers in one to two seconds and its free-tier quota is
 * workable, where Flash allows only 5 requests a minute on the free tier (one
 * ordering turn needs 3 or 4). With a billed key, put the stronger model first:
 * GENIE_MODELS="gemini-3.5-flash,gemini-3.5-flash-lite".
 */
export const DEFAULT_GENIE_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash"];

export interface ResolvedModel {
  /** The preferred model. */
  id: string;
  model: LanguageModel;
  /** Provider options merged into every call (kept here so they travel with the model choice). */
  providerOptions: Record<string, Record<string, unknown>>;
  /** Which models actually answered during this turn. More than one means a fallback happened. */
  used: () => string[];
}

export function genieModelIds(): string[] {
  const configured = (process.env.GENIE_MODELS ?? process.env.GENIE_MODEL ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_GENIE_MODELS;
}

export const genieModelId = () => genieModelIds()[0]!;

export function resolveModel(): ResolvedModel {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(
      "GENIE_UNAVAILABLE",
      503,
      "Genie is not configured on this server: no model API key is set (GEMINI_API_KEY).",
    );
  }
  const ids = genieModelIds();
  const google = createGoogleGenerativeAI({ apiKey });
  const model = withFallback(
    ids.map((id) => google(id) as LanguageModelV4),
    {
      firstContentMs: Number(process.env.GENIE_FIRST_TOKEN_MS) || undefined,
      onFallback: (e) =>
        console.warn(`[genie] ${e.from} ${e.reason}; ${e.to ? `falling back to ${e.to}` : "no model left"}`),
    },
  );
  return {
    id: ids[0]!,
    model,
    // Ordering food is a short-horizon task: a little thinking helps tool choice, a lot only adds latency.
    providerOptions: { google: { thinkingConfig: { thinkingLevel: process.env.GENIE_THINKING?.trim() || "low" } } },
    used: model.used,
  };
}
