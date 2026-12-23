"use client";

import { ChevronDown, Clock, SearchX, ShieldAlert, ShieldCheck, Star, Store } from "lucide-react";
import { useState } from "react";
import { minutes, plural } from "../../lib/format";
import { notesForPeople, type Card } from "../../lib/trace";
import type { MenuView, SearchRestaurant, SearchView } from "../../lib/types";
import { DishRow } from "./DishRow";

/** The cards that show food to choose from: search results, a menu, and a dish the guardrails blocked. */

function CardShell({ children, tone = "plain" }: { children: React.ReactNode; tone?: "plain" | "warn" }) {
  return (
    <section
      className={`panel animate-rise overflow-hidden rounded-2xl ${tone === "warn" ? "border-saffron-500/45" : ""}`}
    >
      {children}
    </section>
  );
}

function RestaurantHeader({
  r,
  badge,
}: {
  r: Pick<
    SearchRestaurant,
    "name" | "cuisine" | "rating" | "accepting_orders" | "delivers_to_you" | "travel_minutes" | "city"
  >;
  badge?: string;
}) {
  return (
    <header className="flex items-start gap-3 px-4 pt-3.5">
      <span
        className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl ${CUISINE_TILE[r.cuisine] ?? "bg-brass-400/12 text-brass-300"}`}
      >
        <Store className="size-4.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <h4 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base leading-tight font-semibold text-smoke-50">
          {r.name}
          {badge && (
            <span className="rounded-full bg-rani-500/20 px-2 py-0.5 text-[11px] font-semibold text-rani-400">
              {badge}
            </span>
          )}
          {!r.accepting_orders && (
            <span className="rounded-full bg-chilli-500/15 px-2 py-0.5 text-[11px] font-semibold text-chilli-400">
              Closed now
            </span>
          )}
          {r.accepting_orders && !r.delivers_to_you && (
            <span className="rounded-full bg-chilli-500/15 px-2 py-0.5 text-[11px] font-semibold text-chilli-400">
              Does not deliver to you
            </span>
          )}
        </h4>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-xs text-smoke-400">
          <span>{r.cuisine}</span>
          <span className="inline-flex items-center gap-1">
            <Star className="size-3 fill-brass-400 text-brass-400" aria-hidden />
            {r.rating.toFixed(1)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3" aria-hidden />
            {minutes(r.travel_minutes)} away
          </span>
          <span>{r.city}</span>
        </p>
      </div>
    </header>
  );
}

/** Each cuisine's stall has its own colour, so a list of kitchens can be told apart at a glance. */
const CUISINE_TILE: Record<string, string> = {
  "South Indian": "bg-curry-leaf-500/20 text-curry-leaf-400",
  Chinese: "bg-chilli-500/18 text-chilli-400",
  "Street Food": "bg-haldi-400/18 text-haldi-400",
  Healthy: "bg-mint-500/18 text-mint-400",
  "North Indian": "bg-saffron-500/18 text-saffron-400",
  Seafood: "bg-sea-400/18 text-sea-400",
  Biryani: "bg-brass-400/18 text-brass-300",
  Desserts: "bg-rani-500/18 text-rani-400",
};

const SHOW_FIRST = 3;

export function SearchCard({ data }: { data: SearchView }) {
  const [all, setAll] = useState(false);
  const nothing = data.restaurants.length === 0 || data.no_match !== undefined;
  const shown = all ? data.restaurants : data.restaurants.slice(0, SHOW_FIRST);
  const hidden = data.restaurants.length - shown.length;

  if (nothing) {
    return (
      <CardShell tone="warn">
        <header className="flex items-start gap-3 px-4 pt-4">
          <SearchX className="mt-0.5 size-5 shrink-0 text-saffron-400" aria-hidden />
          <div>
            <h4 className="font-semibold text-smoke-50">Nothing matched exactly</h4>
            {notesForPeople(data.notes)
              .slice(0, 2)
              .map((note) => (
                <p key={note} className="mt-1 text-sm text-smoke-300">
                  {note}
                </p>
              ))}
          </div>
        </header>
        {data.alternatives.length > 0 ? (
          <div className="px-4 pt-3 pb-2">
            <p className="text-[11px] font-semibold tracking-[0.18em] text-smoke-500 uppercase">
              Close enough? These are safe for you
            </p>
            <ul className="divide-y divide-white/5">
              {data.alternatives.map((alt) => (
                <DishRow
                  key={alt.dish.id}
                  dish={alt.dish}
                  from={alt.restaurant.name}
                  orderable={alt.restaurant.accepting_orders}
                />
              ))}
            </ul>
          </div>
        ) : (
          <div className="pb-4" />
        )}
      </CardShell>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      {shown.map((r) => (
        <CardShell key={r.id}>
          <RestaurantHeader r={r} badge={r.match === "close_name" ? "Closest match to what you asked" : undefined} />
          <ul className="divide-y divide-white/5 px-4 pt-1 pb-1.5">
            {r.matching_dishes.map((dish) => (
              <DishRow key={dish.id} dish={dish} orderable={r.accepting_orders && r.delivers_to_you} />
            ))}
          </ul>
          {r.matching_dish_count > r.matching_dishes.length && (
            <p className="border-t border-white/5 px-4 py-2 text-xs text-smoke-500">
              {plural(r.matching_dish_count - r.matching_dishes.length, "more matching dish", "more matching dishes")}{" "}
              here. Ask Genie for this kitchen&apos;s menu to see them.
            </p>
          )}
        </CardShell>
      ))}
      {(hidden > 0 || all) && data.restaurants.length > SHOW_FIRST && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="inline-flex cursor-pointer items-center gap-1.5 self-start rounded-lg px-2 py-1 text-sm font-medium text-brass-300 hover:bg-white/5"
        >
          <ChevronDown className={`size-4 transition ${all ? "rotate-180" : ""}`} aria-hidden />
          {all ? "Show fewer" : `Show ${plural(hidden, "more kitchen")}`}
        </button>
      )}
    </div>
  );
}

const MENU_FIRST = 6;

export function MenuCard({ data }: { data: MenuView }) {
  const [all, setAll] = useState(false);
  const shown = all ? data.dishes : data.dishes.slice(0, MENU_FIRST);
  const orderable = data.restaurant.accepting_orders && data.restaurant.delivers_to_you;
  return (
    <CardShell>
      <RestaurantHeader r={data.restaurant} />
      <p className="px-4 pt-2 text-xs text-smoke-500">
        {plural(data.counts.safe_for_you, "dish", "dishes")} you can eat
        {data.counts.blocked > 0 ? `, ${data.counts.blocked} blocked by your diet or allergies` : ""}.
      </p>
      <ul className="divide-y divide-white/5 px-4 pt-1 pb-1.5">
        {shown.map((dish) => (
          <DishRow key={dish.id} dish={dish} orderable={orderable} />
        ))}
      </ul>
      {data.dishes.length > MENU_FIRST && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="flex w-full cursor-pointer items-center justify-center gap-1.5 border-t border-white/5 py-2.5 text-sm font-medium text-brass-300 hover:bg-white/5"
        >
          <ChevronDown className={`size-4 transition ${all ? "rotate-180" : ""}`} aria-hidden />
          {all ? "Show fewer" : `Show all ${data.dishes.length} dishes`}
        </button>
      )}
    </CardShell>
  );
}

const BLOCKED_TITLE: Record<string, string> = {
  ALLERGEN_CONFLICT: "Stopped by your allergy settings",
  DIET_VIOLATION: "Stopped by your diet",
  RESTAURANT_CLOSED: "This kitchen is closed",
  OUTSIDE_DELIVERY_AREA: "Outside your delivery area",
};

export function BlockedCard({ card }: { card: Extract<Card, { kind: "blocked" }> }) {
  const personal = card.code === "ALLERGEN_CONFLICT" || card.code === "DIET_VIOLATION";
  return (
    <CardShell tone="warn">
      <header className="flex items-start gap-3 px-4 pt-4 pb-3">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-saffron-400" aria-hidden />
        <div className="min-w-0">
          <h4 className="font-semibold text-smoke-50">{BLOCKED_TITLE[card.code] ?? "Not allowed"}</h4>
          {(card.reasons.length > 0 ? card.reasons : [card.message]).map((reason) => (
            <p key={reason} className="mt-1 text-sm text-smoke-300">
              {reason}
            </p>
          ))}
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-smoke-500">
            <ShieldCheck className="size-3.5 text-mint-400" aria-hidden />
            {personal
              ? "Twiggy refused this in code. No assistant can add it to your cart."
              : "Twiggy refused this in code. Nothing was added."}
          </p>
        </div>
      </header>
      {card.alternatives.length > 0 && (
        <div className="border-t border-white/5 px-4 pt-3 pb-1.5">
          <p className="text-[11px] font-semibold tracking-[0.18em] text-smoke-500 uppercase">
            Safe for you, from the same kitchen
          </p>
          <ul className="divide-y divide-white/5">
            {card.alternatives.map((dish) => (
              <DishRow key={dish.id} dish={dish} />
            ))}
          </ul>
        </div>
      )}
    </CardShell>
  );
}
