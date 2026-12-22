"use client";

import { memo, type ReactNode } from "react";
import { Lamp } from "../brand/Lamp";
import { parseMarkdown, type Inline } from "../lib/markdown";
import { viewOf, type Card, type TurnView } from "../lib/trace";
import type { GenieMessage, TurnMode } from "../lib/types";
import { BlockedCard, MenuCard, SearchCard } from "./cards/BrowseCards";
import { GroupCard, MemoryCard, ReorderCard } from "./cards/MemoryCards";
import { BillCard, OrderCard, ReconfirmCard, useBillState, type BillFate } from "./cards/OrderCards";
import { PlanChip, Trace, TurnFootnote } from "./Trace";

/* ------------------------------ Genie's words ----------------------------- */

function renderInline(inlines: Inline[]): ReactNode[] {
  return inlines.map((part, i) => {
    if (part.kind === "bold")
      return (
        <strong key={i} className="font-semibold text-smoke-50">
          {part.value}
        </strong>
      );
    if (part.kind === "italic") return <em key={i}>{part.value}</em>;
    if (part.kind === "code")
      return (
        <code key={i} className="rounded bg-white/8 px-1 py-0.5 font-mono text-[0.85em] text-brass-200">
          {part.value}
        </code>
      );
    return <span key={i}>{part.value}</span>;
  });
}

/** Genie's reply as real elements. Model text never becomes HTML. */
export function Prose({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 text-[15px] leading-relaxed text-smoke-100">
      {parseMarkdown(text).map((block, i) => {
        if (block.kind === "heading")
          return (
            <p key={i} className="font-semibold text-smoke-50">
              {renderInline(block.inlines)}
            </p>
          );
        if (block.kind === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List
              key={i}
              className={`flex flex-col gap-1 pl-5 ${block.ordered ? "list-decimal" : "list-disc"} marker:text-brass-500`}
            >
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </List>
          );
        }
        return (
          <p key={i} className="whitespace-pre-line">
            {renderInline(block.inlines)}
          </p>
        );
      })}
    </div>
  );
}

/* --------------------------------- cards ---------------------------------- */

function Bill({ card, fate }: { card: Extract<Card, { kind: "bill" }>; fate: BillFate }) {
  const state = useBillState(card.data, fate);
  return <BillCard data={card.data} state={state} />;
}

function CardView({ card, fate }: { card: Card; fate: BillFate }) {
  switch (card.kind) {
    case "search":
      return <SearchCard data={card.data} />;
    case "menu":
      return <MenuCard data={card.data} />;
    case "blocked":
      return <BlockedCard card={card} />;
    case "bill":
      return <Bill card={card} fate={fate} />;
    case "reconfirm":
      return fate === "latest" ? <ReconfirmCard card={card} /> : null;
    case "order":
      return <OrderCard card={card} />;
    case "reorder":
      return <ReorderCard card={card} />;
    case "memory":
      return <MemoryCard card={card} />;
    case "group":
      return <GroupCard card={card} />;
  }
}

/* -------------------------------- messages -------------------------------- */

export function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="animate-rise max-w-[85%] rounded-3xl rounded-br-lg border border-saffron-500/35 bg-linear-to-b from-saffron-500/22 to-saffron-600/12 px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap text-smoke-50">
        {text}
      </p>
    </div>
  );
}

const WORKING_LINE: Record<TurnMode | "waiting", string> = {
  waiting: "Rubbing the lamp…",
  act: "Jo hukum, mere aaka…",
  clarify: "Ek sawaal, aaka…",
  confirm: "Hukum ki taameel ho rahi hai…",
};

export function GenieAvatar({ busy = false }: { busy?: boolean }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-full border border-brass-500/40 bg-night-800 shadow-[0_0_18px_-4px_rgb(232_182_83/0.5)]">
      <Lamp className={`h-5.5 w-6.5 ${busy ? "animate-float" : ""}`} />
    </span>
  );
}

/** The line shown while Genie has been called but has not said anything yet. */
export function WorkingLine({ mode }: { mode: TurnMode | "waiting" }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-brass-300 italic">
      <span className="flex gap-1" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-1.5 animate-bounce rounded-full bg-brass-400"
            style={{ animationDelay: `${i * 0.15}s` }}
          />
        ))}
      </span>
      {WORKING_LINE[mode]}
    </p>
  );
}

function GenieTurnInner({
  message,
  fate,
  streaming,
}: {
  message: GenieMessage;
  /** Whether this message's bill is still the one on the table, was confirmed, or was replaced. */
  fate: BillFate;
  /** This message is still arriving. */
  streaming: boolean;
}) {
  const view: TurnView = viewOf(message);
  const silent = !streaming && view.text === "";
  // Options to browse appear once the turn has settled: if Genie goes on to build a cart,
  // the bill is the result, and a list that appears and then vanishes is worse than a short wait.
  const cards = streaming ? view.cards.filter((c) => c.kind !== "search" && c.kind !== "menu") : view.cards;

  return (
    <article className="flex gap-3" aria-label="Genie">
      <GenieAvatar busy={streaming} />
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-1">
        {view.plan && <PlanChip plan={view.plan} />}
        <Trace steps={view.steps} />
        {cards.map((card) => (
          <CardView key={`${card.kind}-${card.id}`} card={card} fate={fate} />
        ))}
        {view.text !== "" && <Prose text={view.text} />}
        {streaming && view.text === "" && <WorkingLine mode={view.plan?.mode ?? "waiting"} />}
        {silent && (
          <p className="rounded-xl border border-white/8 bg-night-900/60 px-3 py-2 text-sm text-smoke-300">
            {view.steps.length > 0
              ? "Genie ran out of breath before replying. Everything it did is listed above, and nothing was ordered unless a step says so."
              : "Genie did not manage a reply this time. Nothing was changed. Please try again."}
          </p>
        )}
        {!streaming && view.meta && <TurnFootnote meta={view.meta} />}
      </div>
    </article>
  );
}

export const GenieTurn = memo(GenieTurnInner);
