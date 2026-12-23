"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import {
  ArrowUp,
  CloudOff,
  CloudRain,
  CloudSun,
  History,
  Hourglass,
  LoaderCircle,
  MapPin,
  Mic,
  MicOff,
  Pencil,
  RotateCcw,
  Snowflake,
  Square,
  Sun,
  TriangleAlert,
  Volume2,
  VolumeX,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Plate } from "../brand/Food";
import { Lamp } from "../brand/Lamp";
import { api } from "../lib/api";
import { ago, allergenLabel, dietLabel, greeting, rupees } from "../lib/format";
import { chatRows } from "../lib/live";
import { activityOf, describeChatError, stepsOf, textOfMessage, viewOf, type ChatFailure } from "../lib/trace";
import type { GenieMessage, PreferencesView, PublicUser, SuggestionsView, VegType } from "../lib/types";
import { MIC_LABEL, SEND_DELAY_MS } from "../lib/voice";
import { Button, VegMark } from "../ui/kit";
import { useBillState, type BillFate } from "./cards/OrderCards";
import { LiveUpdateRow, useChatOrders } from "./LiveUpdates";
import { GenieAvatar, GenieTurn, UserBubble, WorkingLine } from "./Message";
import { useTwiggy } from "./twiggy";
import { useVoice, type LevelMeter, type Voice } from "./voice";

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

/** Things to say, each with the dish it brings to mind. */
function suggestionsFor(user: PublicUser): Array<[text: string, dish: string]> {
  const budget = user.default_budget ?? 300;
  const under = Math.max(150, Math.min(400, Math.round((budget * 0.6) / 50) * 50));
  return [
    [
      `Something spicy under ₹${under}, here in 30 minutes`,
      user.diet === "nonveg" ? "Chettinad Chicken" : "Kadai Paneer",
    ],
    user.diet === "nonveg"
      ? ["Chicken biryani for two", "Hyderabadi Chicken Biryani"]
      : ["Paneer tikka for two", "Paneer Tikka Salad"],
    ["Kuch meetha ho jaye, 200 ke andar", "Gulab Jamun"],
    ["What's good right now?", "Veg Thali"],
  ];
}

/**
 * Preference memory, offered before the user types anything: the order they
 * place most often, by name. Tapping it sends an ordinary message, so it goes
 * through Genie, the bill and the yes like any other request.
 */
function UsualCard({ onPick }: { onPick: (text: string) => void }) {
  const [prefs, setPrefs] = useState<PreferencesView | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .preferences()
      .then((p) => !cancelled && setPrefs(p))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const usual = prefs?.usual?.can_reorder ? prefs.usual : null;
  const basket = usual ?? (prefs?.last_order?.can_reorder ? prefs.last_order : null);
  if (!basket) return null;
  const items = basket.items.map((i) => `${i.quantity} × ${i.name}`).join(", ");
  return (
    <button
      type="button"
      onClick={() =>
        onPick(
          usual
            ? `My usual from ${basket.restaurant.name}, please`
            : `Same as last time from ${basket.restaurant.name}, please`,
        )
      }
      className="panel animate-rise flex w-full cursor-pointer items-center gap-4 rounded-2xl border-rani-500/35 px-4 py-3 text-left transition hover:-translate-y-0.5 hover:border-rani-400/70"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-rani-500/18 text-rani-400">
        <History className="size-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-semibold tracking-[0.2em] text-rani-400 uppercase">
          {usual
            ? `Your usual · ordered ${usual.times_ordered} times`
            : `Same as last time · ${ago(basket.last_ordered_at)}`}
        </span>
        <span className="block truncate font-display text-lg text-brass-300">{basket.restaurant.name}</span>
        <span className="block truncate text-sm text-smoke-300">
          {items} · was {rupees(basket.total_then)}
        </span>
      </span>
      <span className="shrink-0 text-sm font-semibold text-saffron-400">Order it again</span>
    </button>
  );
}

const MOOD_ICON = { rainy: CloudRain, hot: Sun, cold: Snowflake, pleasant: CloudSun };

/**
 * What is good right now: ideas from the time of day and the weather in the
 * user's city, each with a dish they can order. Tapping an idea sends its
 * sentence to Genie; tapping Add puts the dish straight in the cart.
 */
function RightNow({ onPick }: { onPick: (text: string) => void }) {
  const { add, pendingDish } = useTwiggy();
  const [data, setData] = useState<SuggestionsView | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .suggestions()
      .then((s) => !cancelled && setData(s))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  if (!data || data.ideas.length === 0) return null;
  const weather = data.context.weather;
  const Icon = weather ? MOOD_ICON[weather.mood] : null;

  return (
    <section aria-label="Suggestions for right now" className="animate-rise w-full text-left">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="font-display text-xl text-brass-300">{data.headline}</h2>
        <p className="flex items-center gap-1.5 text-xs text-smoke-400">
          {Icon && <Icon className="size-3.5 text-brass-300" aria-hidden />}
          {weather ? `${weather.condition} in ${data.context.city}` : null}
          {weather ? <span aria-hidden>·</span> : null}
          {data.context.local_time}
        </p>
      </div>
      <p className="mt-0.5 text-xs text-smoke-500">{data.reason}</p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-3">
        {data.ideas.map((idea) => {
          const dish = idea.dishes[0]!;
          return (
            <li key={idea.title} className="panel flex flex-col rounded-2xl p-3">
              <button
                type="button"
                onClick={() => onPick(idea.say)}
                className="group/idea flex cursor-pointer items-start gap-2 text-left"
                title={`Ask Genie: ${idea.say}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-smoke-50">{idea.title}</span>
                  <span className="mt-0.5 block text-xs leading-snug text-smoke-400">{idea.why}</span>
                </span>
                <Plate
                  dish={dish.name}
                  className="-mt-1 -mr-1 size-14 transition-transform duration-300 group-hover/idea:rotate-12"
                />
              </button>
              <div className="mt-auto border-t border-white/6 pt-2">
                <p className="mt-2 flex items-start gap-1.5 text-sm leading-snug text-smoke-100">
                  <span className="mt-0.5 shrink-0">
                    <VegMark type={dish.veg_type} />
                  </span>
                  <span className="line-clamp-2">{dish.name}</span>
                </p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="min-w-0 text-[11px] leading-tight text-smoke-500">
                    <span className="block font-semibold text-brass-300">
                      {rupees(dish.price)} · {dish.eta_minutes} min
                    </span>
                    <span className="block truncate">{dish.restaurant_name}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="brass"
                    busy={pendingDish === dish.id}
                    onClick={() => void add({ id: dish.id, name: dish.name })}
                  >
                    Add
                  </Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function EmptyState({ user, onPick }: { user: PublicUser; onPick: (text: string) => void }) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center gap-6 px-2 py-10 text-center">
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
      <UsualCard onPick={onPick} />
      <RightNow onPick={onPick} />
      <ul className="grid w-full gap-2 sm:grid-cols-2">
        {suggestionsFor(user).map(([text, dish]) => (
          <li key={text}>
            <button
              type="button"
              onClick={() => onPick(text)}
              className="panel group flex h-full w-full cursor-pointer items-center gap-3 rounded-2xl py-2.5 pr-4 pl-3 text-left text-sm text-smoke-100 transition hover:-translate-y-0.5 hover:border-brass-400/60"
            >
              <Plate dish={dish} className="size-9 transition-transform duration-300 group-hover:rotate-12" />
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

/**
 * The glow around the microphone button while it records. It grows with the
 * speaker's voice, so a ring that does not move is the page saying, without
 * words, that no sound is reaching it.
 */
function MicRing({ level }: { level: LevelMeter }) {
  const loud = useSyncExternalStore(level.subscribe, level.get, () => 0);
  return (
    <>
      <span
        aria-hidden
        className="absolute inset-0 rounded-full bg-rani-500/35 transition-transform duration-100 ease-out"
        style={{ transform: `scale(${1 + loud * 0.75})`, opacity: 0.35 + loud * 0.5 }}
      />
      <span aria-hidden className="absolute inset-0 rounded-full ring-1 ring-rani-400/50" />
    </>
  );
}

/** Which microphone is listening, with a way to change it. Shown only where there is a choice to make. */
function MicPicker({ voice }: { voice: Voice }) {
  if (voice.inputs.length < 2) return null;
  return (
    <label className="mt-1.5 flex items-center justify-center gap-1.5 text-[11px] text-smoke-500">
      <Mic className="size-3 shrink-0" aria-hidden />
      <span className="sr-only">Microphone</span>
      <select
        value={voice.inputId ?? ""}
        onChange={(e) => voice.setInput(e.target.value || null)}
        disabled={voice.mic !== "idle" && voice.mic !== "denied"}
        className="max-w-64 cursor-pointer truncate rounded-md border border-white/10 bg-night-900 px-1.5 py-0.5 text-[11px] text-smoke-300 hover:border-brass-400/50 focus:outline-none disabled:opacity-50"
      >
        <option value="">System default</option>
        {voice.inputs.map((input) => (
          <option key={input.id} value={input.id}>
            {input.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Composer({
  busy,
  text,
  onText,
  onSend,
  onStop,
  voice,
  pendingSend,
  onCancelPending,
}: {
  busy: boolean;
  text: string;
  /** The user edited the box by hand. */
  onText: (text: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  voice: Voice;
  /** A heard sentence is on screen and about to be sent. */
  pendingSend: boolean;
  onCancelPending: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const listening = voice.mic === "listening";

  // The box grows with what is in it, whether it was typed or heard.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const submit = () => {
    const value = text.trim();
    if (!value || busy) return;
    onSend(value);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  const round =
    "grid size-11 shrink-0 cursor-pointer place-items-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className={`panel relative flex items-end gap-2 overflow-hidden rounded-[1.75rem] p-2 pl-5 focus-within:border-brass-400/60 ${
        listening ? "border-rani-400/70" : ""
      }`}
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
        onChange={(e) => onText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={
          voice.mic === "transcribing"
            ? "Working out what you said…"
            : listening
              ? voice.lang === "hi-IN"
                ? "बोलिए, सुन रहा हूँ…"
                : "Listening… boliye"
              : "Apni farmaish likhiye…"
        }
        className="max-h-40 min-h-11 flex-1 resize-none bg-transparent py-2.5 text-[15px] text-smoke-50 placeholder:text-smoke-600 focus:outline-none"
      />

      {voice.canListen && (
        <button
          type="button"
          onClick={() => voice.setLang(voice.lang === "en-IN" ? "hi-IN" : "en-IN")}
          aria-label={`Listening language: ${voice.lang === "hi-IN" ? "Hindi" : "English"}. Tap to switch`}
          title="The language the microphone listens in"
          className="mb-1.5 h-8 shrink-0 cursor-pointer rounded-full border border-white/10 px-2.5 text-xs font-semibold text-smoke-300 transition hover:border-brass-400/60 hover:text-smoke-50"
        >
          {voice.lang === "hi-IN" ? "हिं" : "EN"}
        </button>
      )}
      {voice.canSpeak && (
        <button
          type="button"
          onClick={() => voice.setSpeakOn(!voice.speakOn)}
          aria-pressed={voice.speakOn}
          aria-label={voice.speakOn ? "Genie reads replies aloud. Tap to mute" : "Read Genie's replies aloud"}
          title={voice.speakOn ? "Replies are read aloud" : "Read replies aloud"}
          className={`${round} ${
            voice.speakOn
              ? "border-brass-400/70 bg-brass-400/15 text-brass-300"
              : "border-white/10 text-smoke-400 hover:text-smoke-50"
          }`}
        >
          {voice.speakOn ? (
            <Volume2 className={`size-4.5 ${voice.speaking ? "animate-pulse" : ""}`} aria-hidden />
          ) : (
            <VolumeX className="size-4.5" aria-hidden />
          )}
        </button>
      )}
      {voice.canListen && (
        <button
          type="button"
          disabled={busy || voice.mic === "transcribing"}
          onClick={() => {
            if (pendingSend) onCancelPending();
            else if (listening) voice.stopListening();
            else voice.listen();
          }}
          aria-label={MIC_LABEL[voice.mic]}
          title={MIC_LABEL[voice.mic]}
          className={`${round} relative ${
            listening
              ? "border-rani-400 bg-rani-500/25 text-rani-400"
              : voice.mic === "denied"
                ? "border-chilli-500/50 text-chilli-400"
                : "border-white/10 text-smoke-300 hover:border-brass-400/60 hover:text-smoke-50"
          }`}
        >
          {listening &&
            (voice.engine === "server" ? (
              <MicRing level={voice.level} />
            ) : (
              <span className="absolute inset-0 animate-ping rounded-full bg-rani-500/30" aria-hidden />
            ))}
          {voice.mic === "denied" ? (
            <MicOff className="relative size-4.5" aria-hidden />
          ) : voice.mic === "transcribing" ? (
            <LoaderCircle className="relative size-4.5 animate-spin" aria-hidden />
          ) : (
            <Mic className="relative size-4.5" aria-hidden />
          )}
        </button>
      )}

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

      {/* What was heard is shown before it is sent: the bar empties, then it goes. Editing or tapping the mic stops it. */}
      {pendingSend && (
        <span
          aria-hidden
          className="absolute bottom-0 left-0 h-0.5 w-full origin-left bg-rani-400"
          style={{ animation: `shrink ${SEND_DELAY_MS}ms linear forwards` }}
        />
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

  /* The message box, and voice. What the microphone hears is put in the box, shown for a moment, then sent. */
  const [draft, setDraft] = useState("");
  const [heard, setHeard] = useState<string | null>(null);
  const spokenTurn = useRef(false);
  const voice = useVoice({
    onInterim: setDraft,
    onFinal: (text) => {
      setDraft(text);
      setHeard(text);
    },
  });
  const { hush, speak, listen, speakOn, setSpeakOn } = voice;

  /* The conversation with order updates woven in where they happened. New ones arrive by push. */
  const chatOrders = useChatOrders(messages);
  const rows = chatRows(messages, chatOrders);
  const updateCount = rows.length - messages.length;

  // Order updates that are pushed while the chat is open are read out too. Ones already there are not.
  const saidUpdates = useRef<Set<string> | null>(null);
  useEffect(() => {
    const updates = rows.flatMap((row) => (row.kind === "update" ? [row] : []));
    const fresh = saidUpdates.current === null ? [] : updates.filter((u) => !saidUpdates.current!.has(u.update.key));
    saidUpdates.current = new Set(updates.map((u) => u.update.key));
    const newest = fresh.at(-1);
    if (newest && speakOn && !busy) speak(newest.update.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the number of updates; `rows` is rebuilt every render
  }, [updateCount]);

  /* Keep the newest message in view, unless the reader has scrolled up to look at something. */
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [messages, status, failure, updateCount]);

  const send = useCallback(
    (text: string, byVoice = false) => {
      if (busy) return;
      stick.current = true;
      spokenTurn.current = byVoice;
      hush();
      setHeard(null);
      setDraft("");
      clearError();
      void sendMessage({ text });
    },
    [busy, clearError, sendMessage, hush],
  );

  // A heard sentence waits on screen for a moment, then is sent as an ordinary message.
  // Speaking to Genie also turns its voice on: someone who talks expects to be answered aloud.
  useEffect(() => {
    if (heard === null) return;
    const timer = setTimeout(() => {
      setSpeakOn(true);
      send(heard, true);
    }, SEND_DELAY_MS);
    return () => clearTimeout(timer);
  }, [heard, send, setSpeakOn]);

  // When a reply has finished arriving, read it out. After a spoken turn the microphone
  // opens again by itself, so a whole order can be placed without touching the screen.
  const wasBusy = useRef(false);
  useEffect(() => {
    const finished = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!finished || !speakOn) return;
    const reply = messages.at(-1);
    if (!reply || reply.role !== "assistant") return;
    const handsFree = spokenTurn.current;
    speak(textOfMessage(reply), () => {
      if (handsFree) listen();
    });
  }, [busy, speakOn, messages, speak, listen]);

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
            {rows.map((row) =>
              row.kind === "update" ? (
                <LiveUpdateRow key={row.update.key} update={row.update} live={row.live} />
              ) : row.message.role === "user" ? (
                <UserBubble key={row.message.id} text={textOfMessage(row.message)} />
              ) : (
                <GenieTurn
                  key={row.message.id}
                  message={row.message}
                  fate={billFate(messages, row.index, busy)}
                  streaming={busy && row.index === messages.length - 1}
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
          <Composer
            busy={busy}
            text={draft}
            onText={(text) => {
              setHeard(null);
              voice.clearNotice();
              setDraft(text);
            }}
            onSend={(text) => send(text)}
            onStop={() => void stop()}
            voice={voice}
            pendingSend={heard !== null}
            onCancelPending={() => setHeard(null)}
          />
          <p
            className={`mt-2 text-center text-[11px] ${voice.notice && heard === null ? "text-rani-400" : "text-smoke-600"}`}
            role={voice.notice ? "status" : undefined}
          >
            {heard !== null
              ? "Heard you. Sending in a moment: type or tap the mic to change it."
              : voice.notice
                ? voice.notice
                : voice.engine === "server"
                  ? "Rules are enforced by Twiggy in code, not by the AI. This browser has no speech recognition of its own, so a voice recording is sent to Twiggy, transcribed by the AI model and not stored."
                  : voice.engine === "browser"
                    ? "Diet, allergies, the ₹2,000 double-check and the final yes are enforced by Twiggy in code, not by the AI. Voice is recognised by your browser; Twiggy receives only the text."
                    : "Diet, allergies, the ₹2,000 double-check and the final yes are enforced by Twiggy in code, not by the AI."}
          </p>
          <MicPicker voice={voice} />
        </div>
      </div>
    </div>
  );
}
