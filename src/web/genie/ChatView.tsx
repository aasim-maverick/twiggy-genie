"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { ArrowUp, CloudOff, Hourglass, MapPin, Pencil, RotateCcw, Square, TriangleAlert, Wallet } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Lamp } from "../brand/Lamp";
import { allergenLabel, dietLabel, greeting, rupees } from "../lib/format";
import { activityOf, describeChatError, stepsOf, textOfMessage, viewOf, type ChatFailure } from "../lib/trace";
import type { GenieMessage, PublicUser, VegType } from "../lib/types";
import { Button, VegMark } from "../ui/kit";
import { useBillState, type BillFate } from "./cards/OrderCards";
import { GenieAvatar, GenieTurn, UserBubble, WorkingLine } from "./Message";
import { useTwiggy } from "./twiggy";

/**
 * One conversation with Genie.
 *
 * The browser sends only the conversation id and the new message; the server
 * keeps the history and streams back words, tool calls and their results.
 * Whatever arrives is drawn as it arrives: the trace fills in step by step,
 * the cart panel updates the moment a cart tool finishes, and the reply
 * streams in last.
 */

export interface ChatHandle {
  send: (text: string) => void;
}

const DIET_MARK: Record<string, VegType> = { veg: "veg", jain: "veg", eggetarian: "egg", nonveg: "nonveg" };

function ProfileStrip({ user }: { user: PublicUser }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-smoke-300">
      <span className="text-smoke-500">Ordering for</span>
      <span className="font-semibold text-smoke-50">{user.name || "you"}</span>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-white/6 px-2 py-0.5">
        <VegMark type={DIET_MARK[user.diet] ?? "veg"} />
        {dietLabel(user.diet)}
      </span>
      {user.allergens.map((a) => (
        <span key={a} className="rounded-full bg-chilli-500/15 px-2 py-0.5 text-chilli-400">
          no {allergenLabel(a).toLowerCase()}
        </span>
      ))}
      <span className="inline-flex items-center gap-1 rounded-full bg-white/6 px-2 py-0.5">
        <MapPin className="size-3" aria-hidden />
        {user.address ? [user.address.area, user.address.city].filter(Boolean).join(", ") : "No address yet"}
      </span>
      {user.default_budget !== null && (
        <span className="inline-flex items-center gap-1 rounded-full bg-white/6 px-2 py-0.5">
          <Wallet className="size-3" aria-hidden />
          {rupees(user.default_budget)} budget
        </span>
      )}
      <Link
        href="/profile"
        className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-smoke-500 hover:text-brass-300"
      >
        <Pencil className="size-3" aria-hidden />
        Edit
      </Link>
    </div>
  );
}

function suggestionsFor(user: PublicUser): string[] {
  const budget = user.default_budget ?? 300;
  const under = Math.max(150, Math.min(400, Math.round((budget * 0.6) / 50) * 50));
  return [
    `Something spicy under ₹${under}, here in 30 minutes`,
    user.diet === "nonveg" ? "Chicken biryani for two" : "Paneer tikka for two",
    "Kuch meetha ho jaye, 200 ke andar",
    "I'm hungry",
  ];
}

function EmptyState({ user, onPick }: { user: PublicUser; onPick: (text: string) => void }) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-6 px-2 py-10 text-center">
      <Lamp className="animate-float h-32 w-40" smoke />
      <div>
        <p className="text-sm font-semibold tracking-[0.24em] text-smoke-500 uppercase">{greeting()}</p>
        <h1 className="mt-2 font-display text-4xl text-brass-shine sm:text-5xl">
          Farmaiye{user.name ? `, ${user.name}` : ""}.
        </h1>
        <p className="mt-3 text-smoke-300">
          Say what you feel like, in English or Hinglish. I find it, check it against your diet and allergies, and show
          you the bill. Nothing is ordered until you say yes.
        </p>
      </div>
      <ul className="grid w-full gap-2 sm:grid-cols-2">
        {suggestionsFor(user).map((text) => (
          <li key={text}>
            <button
              type="button"
              onClick={() => onPick(text)}
              className="panel h-full w-full cursor-pointer rounded-2xl px-4 py-3 text-left text-sm text-smoke-100 transition hover:-translate-y-0.5 hover:border-brass-400/60"
            >
              {text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FAILURE_ICON = {
  busy: Hourglass,
  limit: Hourglass,
  offline: CloudOff,
  signed_out: TriangleAlert,
  error: TriangleAlert,
};
const FAILURE_TITLE = {
  busy: "Genie is catching its breath",
  limit: "Slow down a little",
  offline: "No connection",
  signed_out: "You have been signed out",
  error: "Genie hit a snag",
};

function FailureCard({
  failure,
  onRetry,
  onDismiss,
}: {
  failure: ChatFailure;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const Icon = FAILURE_ICON[failure.kind];
  return (
    <div role="alert" className="panel animate-rise ml-12 flex items-start gap-3 rounded-2xl border-saffron-500/45 p-4">
      <Icon className="mt-0.5 size-5 shrink-0 text-saffron-400" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-smoke-50">{FAILURE_TITLE[failure.kind]}</p>
        <p className="mt-1 text-sm text-smoke-300">{failure.message}</p>
        {failure.kind === "busy" && (
          <p className="mt-1 text-xs text-smoke-500">
            This demo runs on a free AI model key with a small per-minute quota. Your cart still works: add dishes and
            check out from the panel while Genie rests.
          </p>
        )}
        <div className="mt-3 flex gap-2">
          {failure.kind === "signed_out" ? (
            <Link href="/login?next=/genie" className="text-sm font-semibold text-brass-300 hover:underline">
              Log in again
            </Link>
          ) : (
            <Button size="sm" variant="brass" onClick={onRetry}>
              <RotateCcw className="size-3.5" aria-hidden />
              Try again
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------- quick replies ------------------------------ */

const YES = "Yes, place it";
const NO = "No, don't place it";
const FRESH_BILL = "Preview my order";

function ReplyRow({
  replies,
  onSend,
}: {
  replies: Array<{ text: string; primary?: boolean }>;
  onSend: (t: string) => void;
}) {
  return (
    <div className="ml-12 flex flex-wrap gap-2">
      {replies.map((r) => (
        <Button key={r.text} variant={r.primary ? "primary" : "brass"} onClick={() => onSend(r.text)}>
          {r.text}
        </Button>
      ))}
    </div>
  );
}

function BillReplies({
  card,
  onSend,
}: {
  card: Extract<ReturnType<typeof viewOf>["cards"][number], { kind: "bill" }>;
  onSend: (t: string) => void;
}) {
  const state = useBillState(card.data, "latest");
  return (
    <ReplyRow
      onSend={onSend}
      replies={
        state === "awaiting" ? [{ text: YES, primary: true }, { text: NO }] : [{ text: FRESH_BILL, primary: true }]
      }
    />
  );
}

/** One-tap answers to what Genie just showed. They send an ordinary message: the yes goes through the same gate as a typed one. */
function QuickReplies({ message, onSend }: { message: GenieMessage; onSend: (t: string) => void }) {
  const { cards } = viewOf(message);
  const reconfirm = cards.find((c) => c.kind === "reconfirm");
  if (reconfirm)
    return <ReplyRow onSend={onSend} replies={[{ text: "Yes, I confirm", primary: true }, { text: NO }]} />;
  const bill = cards.find((c) => c.kind === "bill");
  if (bill && bill.kind === "bill") return <BillReplies card={bill} onSend={onSend} />;
  const order = cards.find((c) => c.kind === "order");
  if (order && order.kind === "order" && order.event === "placed")
    return <ReplyRow onSend={onSend} replies={[{ text: "Where is my order?" }]} />;
  return null;
}

/* -------------------------------- composer -------------------------------- */

function Composer({ busy, onSend, onStop }: { busy: boolean; onSend: (text: string) => void; onStop: () => void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);

  const submit = () => {
    const value = text.trim();
    if (!value || busy) return;
    onSend(value);
    setText("");
    if (box.current) box.current.style.height = "auto";
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="panel flex items-end gap-2 rounded-[1.75rem] p-2 pl-5 focus-within:border-brass-400/60"
    >
      <label htmlFor="wish" className="sr-only">
        Your message to Genie
      </label>
      <textarea
        id="wish"
        ref={box}
        rows={1}
        value={text}
        maxLength={2000}
        onChange={(e) => {
          setText(e.target.value);
          e.target.style.height = "auto";
          e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
        }}
        onKeyDown={onKeyDown}
        placeholder="Apni farmaish likhiye…"
        className="max-h-40 min-h-11 flex-1 resize-none bg-transparent py-2.5 text-[15px] text-smoke-50 placeholder:text-smoke-600 focus:outline-none"
      />
      {busy ? (
        <button
          type="button"
          onClick={onStop}
          aria-label="Stop Genie"
          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full border border-smoke-500 text-smoke-100 transition hover:bg-white/8"
        >
          <Square className="size-4 fill-current" aria-hidden />
        </button>
      ) : (
        <button
          type="submit"
          disabled={text.trim() === ""}
          aria-label="Send"
          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full bg-linear-to-b from-saffron-400 to-saffron-600 text-night-950 shadow-[0_8px_24px_-8px_rgb(255_132_25/0.8)] transition hover:from-saffron-300 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
        >
          <ArrowUp className="size-5" strokeWidth={2.5} aria-hidden />
        </button>
      )}
    </form>
  );
}

/**
 * What became of the bill in message `i`: still on the table, confirmed by the
 * next turn, or replaced by something newer.
 */
function billFate(messages: GenieMessage[], i: number, busy: boolean): BillFate {
  const later = messages.slice(i + 1).filter((m) => m.role === "assistant");
  const next = later[0];
  if (!next) return "latest";
  if (stepsOf(next).some((s) => s.tool === "place_order" && s.state === "ok")) return "placed";
  // The reply to this bill is still arriving: do not call it replaced before we know.
  if (busy && later.length === 1) return "latest";
  return "old";
}

/* --------------------------------- the chat -------------------------------- */

export function ChatView({
  id,
  initialMessages,
  user,
  handleRef,
  onBusyChange,
  onTurnDone,
}: {
  id: string;
  initialMessages: GenieMessage[];
  user: PublicUser;
  /** Lets the cart panel send a message into this chat. */
  handleRef: RefObject<ChatHandle | null>;
  onBusyChange: (busy: boolean) => void;
  onTurnDone: () => void;
}) {
  const { refreshCart, refreshOrder } = useTwiggy();

  const transport = useMemo(
    () =>
      new DefaultChatTransport<GenieMessage>({
        api: "/api/chat",
        // The server keeps the conversation. Only the id and the new message travel.
        prepareSendMessagesRequest: ({ id: chatId, messages }) => {
          const last = messages.findLast((m) => m.role === "user");
          return {
            body: {
              id: chatId,
              message: last
                ? { id: last.id, role: "user", parts: last.parts.filter((p) => p.type === "text") }
                : undefined,
            },
          };
        },
      }),
    [],
  );

  const { messages, sendMessage, regenerate, status, error, stop, clearError } = useChat<GenieMessage>({
    id,
    messages: initialMessages,
    transport,
    onFinish: () => {
      void refreshCart();
      void refreshOrder();
      onTurnDone();
    },
  });

  const busy = status === "submitted" || status === "streaming";
  const failure = describeChatError(error);

  /* Keep the newest message in view, unless the reader has scrolled up to look at something. */
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [messages, status, failure]);

  const send = useCallback(
    (text: string) => {
      if (busy) return;
      stick.current = true;
      clearError();
      void sendMessage({ text });
    },
    [busy, clearError, sendMessage],
  );

  useEffect(() => {
    handleRef.current = { send };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef, send]);
  useEffect(() => onBusyChange(busy), [busy, onBusyChange]);

  /* The cart panel follows the tool calls as they complete, not just the end of the turn. */
  const activity = activityOf(messages);
  useEffect(() => {
    if (activity.cart > 0) void refreshCart();
  }, [activity.cart, refreshCart]);
  useEffect(() => {
    if (activity.order > 0) void refreshOrder();
  }, [activity.order, refreshOrder]);

  const last = messages.at(-1);
  const waitingForFirstByte = busy && last?.role === "user";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-white/6 px-4 py-2.5 sm:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <ProfileStrip user={user} />
        </div>
      </div>

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
        }}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 sm:px-6"
      >
        {messages.length === 0 ? (
          <EmptyState user={user} onPick={send} />
        ) : (
          <div
            className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-6"
            role="log"
            aria-live="polite"
            aria-relevant="additions"
          >
            {messages.map((message, i) =>
              message.role === "user" ? (
                <UserBubble key={message.id} text={textOfMessage(message)} />
              ) : (
                <GenieTurn
                  key={message.id}
                  message={message}
                  fate={billFate(messages, i, busy)}
                  streaming={busy && i === messages.length - 1}
                />
              ),
            )}
            {waitingForFirstByte && (
              <div className="flex gap-3">
                <GenieAvatar busy />
                <div className="pt-2">
                  <WorkingLine mode="waiting" />
                </div>
              </div>
            )}
            {failure && !busy && (
              <FailureCard failure={failure} onRetry={() => void regenerate()} onDismiss={clearError} />
            )}
            {!busy && !failure && last?.role === "assistant" && <QuickReplies message={last} onSend={send} />}
          </div>
        )}
      </div>

      <div className="px-4 pt-2 pb-4 sm:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <Composer busy={busy} onSend={send} onStop={() => void stop()} />
          <p className="mt-2 text-center text-[11px] text-smoke-600">
            Diet, allergies, the ₹2,000 double-check and the final yes are enforced by Twiggy in code, not by the AI.
          </p>
        </div>
      </div>
    </div>
  );
}
