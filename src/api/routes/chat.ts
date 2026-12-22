import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createUIMessageStreamResponse } from "ai";
import { prepareTurn, streamTurn } from "@/agent/genie";
import { publicOrigin } from "@/mcp/http";
import { deleteConversation, getConversation, listConversations } from "@/services/chat";
import { badRequest } from "@/services/errors";
import { enforceRateLimit, RATE_LIMITS } from "@/services/rate-limit";
import type { ApiEnv } from "../context";
import { requireAuth } from "../http";
import { errorJson } from "../schemas";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const auth: Record<string, string[]>[] = [{ cookieAuth: [] }, { bearerAuth: [] }];
const idParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" }, example: "chat_8Kq2mZx1" }) });

const ConversationSummarySchema = z
  .object({ id: z.string(), title: z.string(), updated_at: z.string() })
  .openapi("ConversationSummary");
const StoredMessageSchema = z
  .object({
    id: z.string(),
    role: z.enum(["user", "assistant", "system"]),
    parts: z.array(z.unknown()).openapi({ description: "Text and tool parts, in the AI SDK UI message format." }),
    metadata: z
      .record(z.string(), z.unknown())
      .nullish()
      .openapi({ description: "For Genie's messages: why it asked or acted, the model, tokens and timing." }),
  })
  .openapi("ChatMessage");

const list = createRoute({
  method: "get",
  path: "/chats",
  tags: ["Genie"],
  summary: "List my conversations with Genie",
  security: auth,
  responses: {
    200: { description: "Newest first.", content: json(z.object({ chats: z.array(ConversationSummarySchema) })) },
    401: errorJson("Not signed in."),
  },
});

const get = createRoute({
  method: "get",
  path: "/chats/{id}",
  tags: ["Genie"],
  summary: "Get one conversation with its messages",
  security: auth,
  request: { params: idParam },
  responses: {
    200: {
      description: "The conversation.",
      content: json(ConversationSummarySchema.extend({ messages: z.array(StoredMessageSchema) })),
    },
    401: errorJson("Not signed in."),
    404: errorJson("No such conversation."),
  },
});

const remove = createRoute({
  method: "delete",
  path: "/chats/{id}",
  tags: ["Genie"],
  summary: "Delete a conversation",
  security: auth,
  request: { params: idParam },
  responses: {
    204: { description: "Deleted." },
    401: errorJson("Not signed in."),
    404: errorJson("No such conversation."),
  },
});

export const chatRoutes = new OpenAPIHono<ApiEnv>();
chatRoutes.use("/chat", requireAuth());
chatRoutes.use("/chats", requireAuth());
chatRoutes.use("/chats/*", requireAuth());

chatRoutes.openapi(list, async (c) =>
  c.json({ chats: await listConversations(c.get("db"), c.get("auth").user.id) }, 200),
);

chatRoutes.openapi(get, async (c) =>
  c.json(await getConversation(c.get("db"), c.get("auth").user.id, c.req.valid("param").id), 200),
);

chatRoutes.openapi(remove, async (c) => {
  await deleteConversation(c.get("db"), c.get("auth").user.id, c.req.valid("param").id);
  return c.body(null, 204);
});

/* -------------------------------------------------------------------------- */
/* POST /api/chat: one turn with Genie, streamed                               */
/* -------------------------------------------------------------------------- */

chatRoutes.openAPIRegistry.registerPath({
  method: "post",
  path: "/chat",
  tags: ["Genie"],
  summary: "Send a message to Genie (streaming)",
  description:
    "Send the conversation id and ONLY the new user message. The server keeps the history. " +
    "The response is a server-sent event stream in the AI SDK UI message format: text deltas, tool calls with their inputs " +
    "and results, and message metadata that says why Genie asked, acted or confirmed.",
  security: auth,
  request: {
    body: {
      required: true,
      content: json(
        z.object({
          id: z.string().openapi({
            example: "chat_8Kq2mZx1",
            description: "Conversation id, chosen by the client. 8 to 64 URL-safe characters.",
          }),
          message: z.object({
            id: z.string().optional(),
            role: z.literal("user"),
            parts: z.array(z.object({ type: z.literal("text"), text: z.string() })),
          }),
        }),
      ),
    },
  },
  responses: {
    200: { description: "The streamed reply.", content: { "text/event-stream": { schema: z.string() } } },
    400: errorJson("Empty or oversized message, or a bad conversation id."),
    401: errorJson("Not signed in."),
    429: errorJson("Too many messages."),
    503: errorJson("Genie's model is not configured."),
  },
});

interface IncomingMessage {
  id?: unknown;
  role?: unknown;
  parts?: unknown;
  content?: unknown;
}

/** Pulls the text out of an incoming UI message, tolerating the older `content` string form. */
function textOfIncoming(message: IncomingMessage | undefined): string {
  if (!message) return "";
  if (Array.isArray(message.parts)) {
    return message.parts
      .filter((p): p is { type: "text"; text: string } => p?.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n");
  }
  return typeof message.content === "string" ? message.content : "";
}

chatRoutes.post("/chat", async (c) => {
  const db = c.get("db");
  const user = c.get("auth").user;
  await enforceRateLimit(db, `chat:user:${user.id}`, RATE_LIMITS.chatPerUser, c.get("now"));

  const body = (await c.req.json().catch(() => null)) as {
    id?: unknown;
    message?: IncomingMessage;
    messages?: IncomingMessage[];
  } | null;
  if (!body || typeof body !== "object")
    throw badRequest("BAD_REQUEST", "Send JSON with a conversation id and a message.");

  // Only the newest user message is read. Any history a client sends along is ignored:
  // the conversation the model sees is the one the server stored.
  const message =
    body.message ?? (Array.isArray(body.messages) ? body.messages.findLast((m) => m?.role === "user") : undefined);
  if (message && message.role !== undefined && message.role !== "user") {
    throw badRequest("BAD_REQUEST", "Only user messages can be sent.");
  }

  const deps = {
    db,
    model: c.get("genieModel"),
    now: c.get("clock"),
    weather: c.get("weather"),
    origin: publicOrigin(c.req.raw),
  };
  const turn = await prepareTurn(deps, user.id, {
    conversationId: String(body.id ?? ""),
    messageId:
      typeof message?.id === "string" && /^[\w-]{1,64}$/.test(message.id) ? message.id : `usr_${crypto.randomUUID()}`,
    text: textOfIncoming(message),
  });

  const stream = await streamTurn(deps, turn, { abortSignal: c.req.raw.signal });
  return createUIMessageStreamResponse({ stream });
});
