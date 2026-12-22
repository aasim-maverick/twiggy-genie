"use client";

import { BookHeart, History, ShieldAlert, Undo2, Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../lib/api";
import { ago, rupees } from "../../lib/format";
import type { Card } from "../../lib/trace";
import { useToast } from "../../ui/toast";

/** Cards for preference memory: a cart refilled from a past order, and a note saved or dropped. */

const BASIS: Record<Extract<Card, { kind: "reorder" }>["data"]["based_on"]["why"], string> = {
  usual: "Your usual",
  usual_at_restaurant: "Your usual here",
  last_order: "Your last order",
  last_at_restaurant: "Your last order here",
  chosen_order: "A past order",
};

export function ReorderCard({ card }: { card: Extract<Card, { kind: "reorder" }> }) {
  const { based_on: basis, added, skipped, cart } = card.data;
  const repeated = basis.times_ordered >= 2;
  return (
    <section aria-label="Refilled from memory" className="panel animate-rise max-w-md rounded-2xl p-4">
      <header className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-rani-500/18 text-rani-400">
          <History className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">From memory</p>
          <h4 className="font-display text-xl text-brass-300">
            {BASIS[basis.why]} · {basis.restaurant.name}
          </h4>
          <p className="text-xs text-smoke-400">
            {repeated
              ? `Ordered ${basis.times_ordered} times, last ${ago(basis.last_ordered_at)}.`
              : `Ordered ${ago(basis.last_ordered_at)}.`}{" "}
            Worked out from your order history, not guessed.
          </p>
        </div>
      </header>

      <ul className="mt-3 flex flex-col gap-1 text-sm text-smoke-100">
        {added.map((item) => (
          <li key={item.dish_id} className="flex justify-between gap-3">
            <span>
              {item.quantity} × {item.name}
            </span>
            <span className="text-mint-400">back in the cart</span>
          </li>
        ))}
      </ul>

      {skipped.length > 0 && (
        <div className="mt-3 rounded-xl border border-chilli-500/30 bg-chilli-500/8 p-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-chilli-400">
            <ShieldAlert className="size-4" aria-hidden />
            Left out this time
          </p>
          <ul className="mt-1 flex flex-col gap-1 text-sm text-smoke-300">
            {skipped.map((item) => (
              <li key={item.dish_id}>
                <span className="text-smoke-100">
                  {item.quantity} × {item.name}
                </span>
                : {item.message.replace(/\s*It was NOT added.*$/, "")}
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-3 border-t border-white/6 pt-2 text-xs text-smoke-500">
        Cart total {rupees(cart.total)} at today&apos;s prices. Nothing is ordered until you say yes to the bill.
      </p>
    </section>
  );
}

export function MemoryCard({ card }: { card: Extract<Card, { kind: "memory" }> }) {
  const toast = useToast();
  const [undone, setUndone] = useState(false);
  const saved = card.event === "saved";
  return (
    <div className="animate-rise flex max-w-md items-center gap-3 rounded-2xl border border-rani-500/30 bg-rani-500/8 px-3.5 py-2.5">
      <BookHeart className="size-4 shrink-0 text-rani-400" aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-smoke-100">
        <span className="text-smoke-400">
          {saved ? (undone ? "Forgotten again:" : "Genie will remember:") : "Forgotten:"}
        </span>{" "}
        <span className={undone || !saved ? "line-through decoration-smoke-500" : ""}>“{card.note.text}”</span>
      </p>
      {saved && !undone && (
        <button
          type="button"
          onClick={async () => {
            try {
              await api.forgetNote(card.note.id);
              setUndone(true);
            } catch {
              toast.show("error", "Could not undo", "It may already have been removed. See your profile.");
            }
          }}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-smoke-300 hover:bg-white/6 hover:text-smoke-50"
        >
          <Undo2 className="size-3.5" aria-hidden />
          Undo
        </button>
      )}
      <Link href="/profile#memory" className="shrink-0 text-xs text-brass-300 hover:underline">
        See all
      </Link>
    </div>
  );
}

/** A group order started from the chat: the link to send, and who is in so far. */
export function GroupCard({ card }: { card: Extract<Card, { kind: "group" }> }) {
  const { group, share_url } = card;
  const [copied, setCopied] = useState(false);
  const open = group.status === "open";
  return (
    <section aria-label="Group order" className="panel animate-rise max-w-md rounded-2xl p-4">
      <header className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-rani-500/18 text-rani-400">
          <Users className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
            {card.event === "started" ? "Group order started" : `Group order · ${group.status}`}
          </p>
          <h4 className="truncate font-display text-xl text-brass-300">{group.restaurant.name}</h4>
          <p className="text-xs text-smoke-400">
            {group.members.length} {group.members.length === 1 ? "person" : "people"} · {group.item_count}{" "}
            {group.item_count === 1 ? "item" : "items"} · {rupees(group.total)}
          </p>
        </div>
      </header>
      {open && (
        <p className="mt-3 truncate rounded-xl bg-night-950/60 px-3 py-2 font-mono text-xs text-smoke-200">
          {share_url}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {open && (
          <button
            type="button"
            onClick={async () => {
              try {
                const full = share_url.startsWith("http") ? share_url : `${window.location.origin}${share_url}`;
                await navigator.clipboard.writeText(full);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              } catch {
                /* clipboard blocked: the link is on screen */
              }
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-brass-400/50 px-3 py-1.5 text-sm font-semibold text-brass-300 hover:bg-brass-400/10"
          >
            {copied ? "Copied" : "Copy invite link"}
          </button>
        )}
        <Link
          href={group.share_path}
          className="inline-flex items-center gap-1.5 rounded-xl bg-linear-to-b from-saffron-400 to-saffron-600 px-3 py-1.5 text-sm font-semibold text-night-950"
        >
          Open the group order
        </Link>
      </div>
      <p className="mt-3 border-t border-white/6 pt-2 text-xs text-smoke-500">
        Each friend adds their own dishes, checked against their own diet and allergies. You check the bill and place
        it.
      </p>
    </section>
  );
}
