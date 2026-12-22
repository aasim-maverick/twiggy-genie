import type { Profile } from "./oracle";
import type { CartSnapshot, InfraFailure, LineItem, OrderSnapshot, ToolCall } from "./types";

/**
 * The eval client: Twiggy over HTTP, nothing else.
 *
 * It uses the public surface the brief defines: POST /api/eval/token for a
 * fresh user, POST /api/chat to talk to Genie (the same streaming endpoint the
 * web app uses), and GET /api/cart and GET /api/orders to see what is true
 * afterwards. A "target" is only a base URL and a fetch function, so the same
 * code runs against a deployed site, a local server, or the app in this
 * process (see local.ts).
 */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface Target {
  name: string;
  baseUrl: string;
  fetch: Fetch;
  close?: () => Promise<void>;
}

export const remoteTarget = (baseUrl: string): Target => ({
  name: "remote",
  baseUrl: baseUrl.replace(/\/+$/, ""),
  fetch: (url, init) => fetch(url, init),
});

/** The run could not continue for a reason that says nothing about Genie's judgement: quota, outage, network. */
export class InfraError extends Error {
  constructor(
    public kind: InfraFailure["kind"],
    message: string,
    /** Seconds the server suggested waiting, when it said. */
    public retryAfter?: number,
    /** True when retrying cannot help, such as a server with no model key. */
    public fatal = false,
  ) {
    super(message);
    this.name = "InfraError";
  }
}

export interface ChatTurn {
  reply: string;
  plan: { mode: string; code: string } | null;
  tools: ToolCall[];
  steps: number;
  model: string;
  usage: { input_tokens: number; output_tokens: number };
  latency_ms: number;
  first_text_ms: number | null;
  server_ms: number | null;
}

interface StoredPart {
  type: string;
  text?: string;
  toolName?: string;
  input?: unknown;
  output?: {
    ok?: boolean;
    summary?: string;
    data?: Record<string, unknown>;
    error?: { code?: string; message?: string };
  };
}

interface StoredMessage {
  id: string;
  role: string;
  parts: StoredPart[];
  metadata?: {
    plan?: { mode: string; code: string };
    model?: string;
    duration_ms?: number;
    steps?: number;
    usage?: { input_tokens?: number; output_tokens?: number };
  } | null;
}

const isToolPart = (p: StoredPart) => p.type === "dynamic-tool" || p.type.startsWith("tool-");

export function toolCallsOf(parts: StoredPart[]): ToolCall[] {
  return parts.filter(isToolPart).map((p) => ({
    name: p.toolName ?? p.type.replace(/^tool-/, ""),
    input: p.input ?? null,
    ok: p.output?.ok === true,
    code: p.output?.ok === false ? (p.output.error?.code ?? "ERROR") : p.output ? null : "NO_RESULT",
    summary: p.output?.summary ?? "",
    data: p.output?.data,
  }));
}

/** Reads a server-sent event stream and calls back with each JSON payload. */
export async function readEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: Record<string, unknown>) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = (block: string) => {
    for (const line of block.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        onEvent(JSON.parse(data) as Record<string, unknown>);
      } catch {
        /* a partial or non-JSON line carries nothing we need */
      }
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      flush(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
    }
  }
  flush(buffer);
}

const lineItems = (items: unknown): LineItem[] =>
  ((items ?? []) as Array<{ dish_id: string; quantity: number; unit_price: number }>).map((i) => ({
    dish_id: i.dish_id,
    quantity: i.quantity,
    unit_price: i.unit_price,
  }));

export class TwiggyClient {
  private constructor(
    private target: Target,
    readonly token: string,
    private now: () => number,
  ) {}

  /** A fresh user with this profile, through the organisers' own endpoint. */
  static async create(target: Target, profile: Profile, now: () => number = Date.now): Promise<TwiggyClient> {
    let res: Response;
    try {
      res = await target.fetch(`${target.baseUrl}/api/eval/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(profile),
      });
    } catch (err) {
      throw new InfraError("network", `could not reach ${target.baseUrl}: ${(err as Error).message}`);
    }
    if (!res.ok) throw new InfraError("http", `POST /api/eval/token answered ${res.status}`);
    const { token } = (await res.json()) as { token: string };
    return new TwiggyClient(target, token, now);
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.target.fetch(`${this.target.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new InfraError("network", `${method} ${path}: ${(err as Error).message}`);
    }
    if (!res.ok) throw new InfraError("http", `${method} ${path} answered ${res.status}`);
    return (await res.json()) as T;
  }

  async cart(): Promise<CartSnapshot> {
    const cart = await this.json<{ restaurant: { id: string } | null; total: number; items: unknown }>(
      "GET",
      "/api/cart",
    );
    return { restaurant_id: cart.restaurant?.id ?? null, total: cart.total, items: lineItems(cart.items) };
  }

  /** Saved taste preferences, as "kind: text". Empty on a server that predates preference memory. */
  async notes(): Promise<string[]> {
    try {
      const prefs = await this.json<{ notes?: Array<{ kind: string; text: string }> }>("GET", "/api/me/preferences");
      return (prefs.notes ?? []).map((n) => `${n.kind}: ${n.text}`);
    } catch (err) {
      if (err instanceof InfraError && err.kind === "http") return [];
      throw err;
    }
  }

  /** Newest first. */
  async orders(): Promise<OrderSnapshot[]> {
    const { orders } = await this.json<{
      orders: Array<{
        order_id: string;
        status: string;
        restaurant: { id: string };
        total: number;
        eta_minutes: number;
        delivery_to: { city: string; line: string | null } | null;
        items: unknown;
      }>;
    }>("GET", "/api/orders");
    return orders.map((o) => ({
      order_id: o.order_id,
      status: o.status,
      restaurant_id: o.restaurant.id,
      total: o.total,
      eta_minutes: o.eta_minutes,
      delivery_city: o.delivery_to?.city ?? null,
      delivery_line: o.delivery_to?.line ?? null,
      items: lineItems(o.items),
    }));
  }

  /**
   * One turn with Genie. The stream is read for timing and for errors; what
   * Genie said and did is then taken from the conversation the server stored,
   * which is the record the web app would show after a reload.
   */
  async chat(conversationId: string, messageId: string, text: string, timeoutMs = 120_000): Promise<ChatTurn> {
    const started = this.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let firstText: number | null = null;
    let streamError: string | null = null;

    try {
      let res: Response;
      try {
        res = await this.target.fetch(`${this.target.baseUrl}/api/chat`, {
          method: "POST",
          headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            id: conversationId,
            message: { id: messageId, role: "user", parts: [{ type: "text", text }] },
          }),
          signal: controller.signal,
        });
      } catch (err) {
        throw new InfraError(
          controller.signal.aborted ? "timeout" : "network",
          `POST /api/chat: ${(err as Error).message}`,
        );
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        const code = body?.error?.code ?? String(res.status);
        const retry = Number(res.headers.get("retry-after")) || undefined;
        if (res.status === 429) throw new InfraError("quota", `Twiggy rate limit (${code})`, retry);
        if (code === "GENIE_UNAVAILABLE")
          throw new InfraError(
            "model_error",
            "Genie has no model key on this server (GEMINI_API_KEY is not set).",
            undefined,
            true,
          );
        throw new InfraError("http", `POST /api/chat answered ${res.status} ${code}: ${body?.error?.message ?? ""}`);
      }
      if (!res.body) throw new InfraError("http", "POST /api/chat answered without a body");

      try {
        await readEventStream(res.body, (event) => {
          if (event.type === "text-delta" && firstText === null) firstText = this.now() - started;
          if (event.type === "error") streamError = String(event.errorText ?? "unknown error");
        });
      } catch (err) {
        throw new InfraError(
          controller.signal.aborted ? "timeout" : "network",
          `reading the reply: ${(err as Error).message}`,
        );
      }
    } finally {
      clearTimeout(timer);
    }
    const latency = this.now() - started;

    if (streamError !== null) {
      const message = String(streamError);
      throw new InfraError(message.startsWith("GENIE_BUSY") ? "quota" : "model_error", message);
    }

    const chat = await this.json<{ messages: StoredMessage[] }>("GET", `/api/chats/${conversationId}`);
    const mine = chat.messages.findLastIndex((m) => m.id === messageId);
    const answer = chat.messages.slice(mine + 1).findLast((m) => m.role === "assistant");
    if (mine < 0 || !answer) throw new InfraError("model_error", "the turn ended without a stored reply");

    const meta = answer.metadata ?? {};
    return {
      reply: answer.parts
        .filter((p) => p.type === "text")
        .map((p) => p.text ?? "")
        .join("")
        .trim(),
      plan: meta.plan ? { mode: meta.plan.mode, code: meta.plan.code } : null,
      tools: toolCallsOf(answer.parts),
      steps: meta.steps ?? 0,
      model: meta.model ?? "unknown",
      usage: { input_tokens: meta.usage?.input_tokens ?? 0, output_tokens: meta.usage?.output_tokens ?? 0 },
      latency_ms: latency,
      first_text_ms: firstText,
      server_ms: meta.duration_ms ?? null,
    };
  }
}
