import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";

/**
 * A language model that is really a list of models tried in order.
 *
 * Hosted models fail in ordinary ways: a per-minute quota runs out, a model is
 * overloaded, a connection stalls. For a chat that is in the middle of an
 * order, "please try again" is a poor answer when a sibling model could have
 * replied. So each call goes to the first healthy model; if that one refuses,
 * errors, or stays silent past a deadline, the SAME call is replayed on the
 * next. A model that just failed is rested for a while so later calls skip it.
 *
 * It only falls back before any content has been streamed. Once a model has
 * started answering, its answer is committed: switching mid-sentence would
 * produce a reply stitched together from two models.
 */

export interface FallbackOptions {
  /** How long to wait for a model to start answering before trying the next one. */
  firstContentMs?: number;
  /** After every model has failed once, wait this long and go round once more. 0 disables the second round. */
  retryAfterMs?: number;
  /** Called when a model is given up on, for logs and tests. */
  onFallback?: (event: { from: string; to: string | null; reason: string }) => void;
  now?: () => number;
}

/**
 * A healthy Flash-Lite call starts answering in one to three seconds. In the eval runs on the free tier,
 * calls that had not started by six seconds almost never started by ten either, so waiting longer only
 * made slow turns slower. GENIE_FIRST_TOKEN_MS overrides it.
 */
export const DEFAULT_FIRST_CONTENT_MS = 6_000;

/** Shared across requests in one server instance: a model that is rate-limited for one user is rate-limited for all. */
const restingUntil = new Map<string, number>();

export const resetModelHealth = () => restingUntil.clear();

/**
 * How long the provider asked us to wait, in milliseconds. A per-minute limit says "retry in 12.5s";
 * a per-day limit says "retry in 14h36m55s". Reading only the seconds of the second form (as this
 * code first did) rests the model for a minute and then knocks on a door that stays shut all day.
 */
export function retryHintMs(message: string): number | null {
  const m = /retry in\s+(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)s)?/i.exec(message);
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return null;
  return Math.ceil((Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000);
}

/** A model that is out of its daily quota is skipped for this long before it is tried again. */
const LONGEST_REST_MS = 60 * 60_000;

export function describe(err: unknown): { reason: string; restMs: number } {
  const message = err instanceof Error ? err.message : String(err);
  const status = (err as { statusCode?: number })?.statusCode;
  if (status === 429 || /quota|rate.?limit|resource.?exhausted/i.test(message)) {
    const hint = retryHintMs(message) ?? 30_000;
    return { reason: "rate limited", restMs: Math.min(LONGEST_REST_MS, hint + 1000) };
  }
  if (/timed out|timeout|aborted/i.test(message)) return { reason: "no answer in time", restMs: 90_000 };
  if ((status && status >= 500) || /overloaded|high demand|unavailable/i.test(message))
    return { reason: "overloaded", restMs: 30_000 };
  if (status === 404 || /not found|not supported/i.test(message))
    return { reason: "model unavailable", restMs: 600_000 };
  return { reason: message.slice(0, 120), restMs: 15_000 };
}

/** Stream parts that carry no content; a model has not "started answering" until something else arrives. */
const PREAMBLE = new Set(["stream-start", "response-metadata", "raw"]);

export function withFallback(
  models: LanguageModelV4[],
  options: FallbackOptions = {},
): LanguageModelV4 & { used: () => string[] } {
  if (models.length === 0) throw new Error("withFallback needs at least one model");
  const firstContentMs = options.firstContentMs ?? DEFAULT_FIRST_CONTENT_MS;
  const retryAfterMs = options.retryAfterMs ?? 1500;
  const now = options.now ?? Date.now;
  const used: string[] = [];

  /** Healthy models first, in the configured order; resting ones last, as a last resort. */
  const order = () => {
    const t = now();
    const healthy = models.filter((m) => (restingUntil.get(m.modelId) ?? 0) <= t);
    const resting = models.filter((m) => !healthy.includes(m));
    return [...healthy, ...resting];
  };

  async function attempt<T>(
    run: (model: LanguageModelV4, signal: AbortSignal) => Promise<T>,
    outer?: AbortSignal,
  ): Promise<T> {
    try {
      return await round(run, outer);
    } catch (err) {
      // Every model failed. Overload is usually brief, so one more round after a short pause
      // often succeeds where an immediate error would have ended the user's turn.
      if (retryAfterMs <= 0 || outer?.aborted) throw err;
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
      if (outer?.aborted) throw err;
      return round(run, outer);
    }
  }

  async function round<T>(
    run: (model: LanguageModelV4, signal: AbortSignal) => Promise<T>,
    outer?: AbortSignal,
  ): Promise<T> {
    const candidates = order();
    let lastError: unknown;
    for (let i = 0; i < candidates.length; i++) {
      const model = candidates[i]!;
      const controller = new AbortController();
      const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;
      const timer = setTimeout(
        () => controller.abort(new Error(`${model.modelId} timed out after ${firstContentMs} ms`)),
        firstContentMs,
      );
      try {
        const result = await run(model, signal);
        used.push(model.modelId);
        return result;
      } catch (err) {
        if (outer?.aborted) throw err; // the caller gave up; do not burn another model on it
        lastError = controller.signal.aborted ? controller.signal.reason : err;
        const { reason, restMs } = describe(lastError);
        restingUntil.set(model.modelId, now() + restMs);
        options.onFallback?.({ from: model.modelId, to: candidates[i + 1]?.modelId ?? null, reason });
        controller.abort();
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  const wrapped = Object.create(models[0]!) as LanguageModelV4 & { used: () => string[] };
  wrapped.used = () => [...new Set(used)];

  wrapped.doGenerate = (callOptions) =>
    attempt(
      async (model, signal) => model.doGenerate({ ...callOptions, abortSignal: signal }),
      callOptions.abortSignal,
    );

  wrapped.doStream = (callOptions) =>
    attempt(async (model, signal) => {
      const result = await model.doStream({ ...callOptions, abortSignal: signal });
      const reader = result.stream.getReader();

      // Read until the model has produced real content (or failed). Only then is it committed.
      const head: LanguageModelV4StreamPart[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          if (head.every((p) => PREAMBLE.has(p.type))) throw new Error(`${model.modelId} returned an empty response`);
          break;
        }
        if (value.type === "error") {
          await reader.cancel().catch(() => undefined);
          throw value.error;
        }
        head.push(value);
        if (!PREAMBLE.has(value.type)) break;
      }

      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          for (const part of head) controller.enqueue(part);
        },
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        },
        cancel: (reason) => reader.cancel(reason),
      });
      return { ...result, stream };
    }, callOptions.abortSignal);

  return wrapped;
}
