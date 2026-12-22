import { and, asc, desc, eq, max } from "drizzle-orm";
import type { Db } from "@/db/client";
import { chatMessages, conversations } from "@/db/schema";
import { badRequest, notFound } from "./errors";

/**
 * Stored conversations with Genie.
 *
 * The server keeps the history, not the browser. A client sends only its new
 * message; everything the model is shown from earlier turns is what the server
 * itself saved. That matters for safety: a client cannot rewrite history to
 * claim "you already showed me a preview and I said yes".
 */

export interface StoredMessage {
  id: string;
  role: "user" | "assistant" | "system";
  parts: unknown[];
  metadata?: Record<string, unknown> | null;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function assertValidChatId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw badRequest("INVALID_CHAT_ID", "A chat id must be 8 to 64 letters, digits, dashes or underscores.");
  }
}

/**
 * Returns the caller's conversation with this id, creating it on first use.
 * An id that exists but belongs to someone else is reported as not found:
 * conversations are private, and their ids are not a way to probe for them.
 */
export async function openConversation(db: Db, userId: string, id: string, now = new Date()) {
  assertValidChatId(id);
  const [existing] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (existing) {
    if (existing.userId !== userId) throw notFound("CHAT_NOT_FOUND", "No such conversation.");
    return existing;
  }
  const [created] = await db
    .insert(conversations)
    .values({ id, userId, createdAt: now, updatedAt: now })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  // Lost a race with a parallel request for the same new id: read what the winner wrote.
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
  if (!row) throw notFound("CHAT_NOT_FOUND", "No such conversation.");
  return row;
}

export async function loadMessages(db: Db, conversationId: string): Promise<StoredMessage[]> {
  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.conversationId, conversationId))
    .orderBy(asc(chatMessages.seq));
  return rows.map((r) => ({ id: r.id, role: r.role, parts: r.parts, metadata: r.metadata }));
}

/** Saves messages in order. A message whose id is already stored is updated in place. */
export async function saveMessages(
  db: Db,
  conversationId: string,
  messages: StoredMessage[],
  now = new Date(),
): Promise<void> {
  if (messages.length === 0) return;
  await db.transaction(async (tx) => {
    const [top] = await tx
      .select({ seq: max(chatMessages.seq) })
      .from(chatMessages)
      .where(eq(chatMessages.conversationId, conversationId));
    let next = (top?.seq ?? -1) + 1;
    for (const m of messages) {
      const [existing] = await tx.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.id, m.id));
      if (existing) {
        await tx
          .update(chatMessages)
          .set({ parts: m.parts, metadata: m.metadata ?? null })
          .where(and(eq(chatMessages.id, m.id), eq(chatMessages.conversationId, conversationId)));
      } else {
        await tx.insert(chatMessages).values({
          id: m.id,
          conversationId,
          seq: next++,
          role: m.role,
          parts: m.parts,
          metadata: m.metadata ?? null,
          createdAt: now,
        });
      }
    }
    await tx.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, conversationId));
  });
}

export async function setTitleIfNew(db: Db, conversationId: string, firstUserText: string): Promise<void> {
  const title = firstUserText.replace(/\s+/g, " ").trim().slice(0, 60) || "New chat";
  await db
    .update(conversations)
    .set({ title })
    .where(and(eq(conversations.id, conversationId), eq(conversations.title, "New chat")));
}

export async function listConversations(db: Db, userId: string, limit = 30): Promise<ConversationSummary[]> {
  const rows = await db
    .select()
    .from(conversations)
    .where(eq(conversations.userId, userId))
    .orderBy(desc(conversations.updatedAt))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, title: r.title, updated_at: r.updatedAt.toISOString() }));
}

export async function getConversation(db: Db, userId: string, id: string) {
  assertValidChatId(id);
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
  if (!row) throw notFound("CHAT_NOT_FOUND", "No such conversation.");
  return {
    id: row.id,
    title: row.title,
    updated_at: row.updatedAt.toISOString(),
    messages: await loadMessages(db, row.id),
  };
}

export async function deleteConversation(db: Db, userId: string, id: string): Promise<void> {
  assertValidChatId(id);
  const gone = await db
    .delete(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
    .returning({ id: conversations.id });
  if (gone.length === 0) throw notFound("CHAT_NOT_FOUND", "No such conversation.");
}
