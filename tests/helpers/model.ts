import type { LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { ResolvedModel } from "@/agent/model";

/** What a scripted model does on one call: say something, call tools, or both. */
export interface ScriptStep {
  text?: string;
  calls?: Array<{ name: string; input?: Record<string, unknown> }>;
}

export type Script = Array<ScriptStep | ((call: LanguageModelV4CallOptions) => ScriptStep)>;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/**
 * A language model that follows a script instead of thinking. Each call to the
 * model consumes the next step. It lets tests play "what if the model does X?"
 * (including things a well-behaved model would never do) and see what the
 * harness lets through. `mock.doStreamCalls` records what the model was shown.
 */
export function scriptedModel(script: Script): {
  resolved: ResolvedModel;
  mock: MockLanguageModelV4;
  remaining: () => number;
} {
  let i = 0;
  let n = 0;
  const mock: MockLanguageModelV4 = new MockLanguageModelV4({
    modelId: "scripted",
    doStream: async (call) => {
      const next = script[i++] ?? { text: "(script exhausted)" };
      const step = typeof next === "function" ? next(call) : next;
      const chunks: LanguageModelV4StreamPart[] = [{ type: "stream-start", warnings: [] }];
      for (const c of step.calls ?? []) {
        chunks.push({
          type: "tool-call",
          toolCallId: `call_${++n}`,
          toolName: c.name,
          input: JSON.stringify(c.input ?? {}),
        });
      }
      if (step.text) {
        chunks.push(
          { type: "text-start", id: `t${i}` },
          { type: "text-delta", id: `t${i}`, delta: step.text },
          { type: "text-end", id: `t${i}` },
        );
      }
      chunks.push({
        type: "finish",
        finishReason: { unified: step.calls?.length ? "tool-calls" : "stop", raw: undefined },
        usage,
      });
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  return {
    mock,
    resolved: { id: "scripted", model: mock, providerOptions: {}, used: () => ["scripted"] },
    remaining: () => script.length - i,
  };
}

/** The tool names a model call was offered, and the tool choice it was given. */
export function offered(call: LanguageModelV4CallOptions): { tools: string[]; toolChoice: unknown } {
  return { tools: (call.tools ?? []).map((t) => t.name), toolChoice: call.toolChoice };
}
