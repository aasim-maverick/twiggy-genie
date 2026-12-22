import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { generateText, simulateReadableStream, streamText } from "ai";
import { beforeEach, describe, expect, it } from "vitest";
import { describe as describeFailure, resetModelHealth, retryHintMs, withFallback } from "@/agent/fallback";

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const finish: LanguageModelV4StreamPart = { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage };

type Behaviour = "ok" | "quota" | "silent" | "error-part" | "empty";

/** A fake model that answers with its own name, or fails in a chosen way. */
function fake(id: string, behaviour: () => Behaviour): LanguageModelV4 & { calls: number } {
  const model = {
    specificationVersion: "v4",
    provider: "fake",
    modelId: id,
    supportedUrls: {},
    calls: 0,
    doGenerate: async () => {
      throw new Error("not used");
    },
    doStream: async ({ abortSignal }: { abortSignal?: AbortSignal }) => {
      model.calls++;
      const b = behaviour();
      if (b === "quota") {
        throw Object.assign(new Error("You exceeded your current quota. Please retry in 34.2s."), { statusCode: 429 });
      }
      if (b === "silent") {
        return {
          stream: new ReadableStream<LanguageModelV4StreamPart>({
            start(controller) {
              abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason));
            },
          }),
        };
      }
      const chunks: LanguageModelV4StreamPart[] = [{ type: "stream-start", warnings: [] }];
      if (b === "error-part")
        chunks.push({ type: "error", error: Object.assign(new Error("The model is overloaded"), { statusCode: 503 }) });
      if (b === "ok")
        chunks.push(
          { type: "text-start", id: "1" },
          { type: "text-delta", id: "1", delta: `hello from ${id}` },
          { type: "text-end", id: "1" },
          finish,
        );
      return { stream: simulateReadableStream({ chunks }) };
    },
  };
  return model as unknown as LanguageModelV4 & { calls: number };
}

const ask = async (model: LanguageModelV4) => {
  const result = streamText({ model, prompt: "hi", maxRetries: 0, onError: () => undefined });
  return result.text;
};

beforeEach(() => resetModelHealth());

describe("withFallback", () => {
  it("uses the first model when it is healthy", async () => {
    const a = fake("a", () => "ok");
    const b = fake("b", () => "ok");
    const model = withFallback([a, b]);
    expect(await ask(model)).toBe("hello from a");
    expect(b.calls).toBe(0);
    expect(model.used()).toEqual(["a"]);
  });

  it.each(["quota", "error-part", "empty"] as const)(
    "moves to the next model when the first fails with: %s",
    async (failure) => {
      const events: string[] = [];
      const model = withFallback([fake("a", () => failure), fake("b", () => "ok")], {
        onFallback: (e) => events.push(`${e.from}->${e.to}:${e.reason}`),
      });
      expect(await ask(model)).toBe("hello from b");
      expect(model.used()).toEqual(["b"]);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatch(/^a->b:/);
    },
  );

  it("moves on when a model accepts the call but never starts answering", async () => {
    const model = withFallback([fake("a", () => "silent"), fake("b", () => "ok")], { firstContentMs: 50 });
    const started = Date.now();
    expect(await ask(model)).toBe("hello from b");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("rests a model that just failed, and returns to it once the rest is over", async () => {
    let clock = 1_000_000;
    let aFails = true;
    const a = fake("a", () => (aFails ? "quota" : "ok"));
    const b = fake("b", () => "ok");
    const model = withFallback([a, b], { now: () => clock });

    expect(await ask(model)).toBe("hello from b"); // a fails, rested for ~35 s
    expect(await ask(model)).toBe("hello from b"); // a is skipped without being called
    expect(a.calls).toBe(1);

    aFails = false;
    clock += 40_000;
    expect(await ask(model)).toBe("hello from a"); // rested: a is preferred again
    expect(a.calls).toBe(2);
  });

  it("still tries a resting model when it is the only one left", async () => {
    let fails = 1;
    const a = fake("a", () => (fails-- > 0 ? "quota" : "ok"));
    const model = withFallback([a], { retryAfterMs: 0 });
    await expect(ask(model)).rejects.toThrow(); // first call fails: no other model, the error is surfaced
    expect(await ask(model)).toBe("hello from a"); // next call tries it again despite the rest
  });

  it("fails with the last error when every model fails", async () => {
    const model = withFallback([fake("a", () => "quota"), fake("b", () => "error-part")], { retryAfterMs: 0 });
    let seen: unknown;
    const result = streamText({ model, prompt: "hi", maxRetries: 0, onError: ({ error }) => void (seen = error) });
    await result.consumeStream();
    expect(String((seen as Error).message)).toMatch(/overloaded/);
  });

  it("does not try another model when the caller aborted", async () => {
    const b = fake("b", () => "ok");
    const model = withFallback([fake("a", () => "silent"), b], { firstContentMs: 5000 });
    const controller = new AbortController();
    const pending = generateText({ model, prompt: "hi", maxRetries: 0, abortSignal: controller.signal }).catch(
      (e: Error) => e,
    );
    setTimeout(() => controller.abort(), 30);
    await pending;
    expect(b.calls).toBe(0);
  });

  it("goes round once more after a short pause when every model failed", async () => {
    let failures = 2; // both models fail once, then recover
    const a = fake("a", () => (failures-- > 0 ? "error-part" : "ok"));
    const b = fake("b", () => (failures-- > 0 ? "error-part" : "ok"));
    const model = withFallback([a, b], { retryAfterMs: 10 });
    expect(await ask(model)).toMatch(/^hello from/);
    expect(a.calls + b.calls).toBe(3);
  });

  it("presents itself as the first model", () => {
    const model = withFallback([fake("a", () => "ok"), fake("b", () => "ok")]);
    expect(model.modelId).toBe("a");
    expect(model.specificationVersion).toBe("v4");
  });
});

describe("how long a rate-limited model is rested", () => {
  it("reads per-minute and per-day retry hints", () => {
    expect(retryHintMs("You exceeded your current quota. Please retry in 34.2s.")).toBe(34_200);
    // Seen in the eval run: the daily limit of 20 requests on the free tier.
    expect(retryHintMs("Requests per day limit exceeded. Please retry in 14h36m55.08620315s.")).toBe(52_615_087);
    expect(retryHintMs("Please retry in 2m5s.")).toBe(125_000);
    expect(retryHintMs("Please retry in 250ms.")).toBeNull();
    expect(retryHintMs("quota exceeded")).toBeNull();
  });

  it("rests a model that is out for the day for an hour, not for the seconds part of the hint", () => {
    const perMinute = Object.assign(new Error("quota. Please retry in 12s."), { statusCode: 429 });
    const perDay = Object.assign(new Error("quota. Please retry in 14h36m55.08s."), { statusCode: 429 });
    expect(describeFailure(perMinute)).toEqual({ reason: "rate limited", restMs: 13_000 });
    expect(describeFailure(perDay)).toEqual({ reason: "rate limited", restMs: 3_600_000 });
    expect(describeFailure(Object.assign(new Error("quota"), { statusCode: 429 })).restMs).toBe(31_000);
  });
});
