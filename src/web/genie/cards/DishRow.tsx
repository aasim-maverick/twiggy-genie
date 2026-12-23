"use client";

import { Clock, LoaderCircle, Plus, Star } from "lucide-react";
import { allergenLabel, minutes, rupees } from "../../lib/format";
import type { DishView } from "../../lib/types";
import { Plate } from "../../brand/Food";
import { Spice, VegMark } from "../../ui/kit";
import { useTwiggy } from "../twiggy";

/**
 * One dish, with an Add button that calls the cart API directly: no model
 * call, so it is instant. The server still decides whether the dish may be
 * added; a blocked dish shows why instead of a button.
 */
export function DishRow({
  dish,
  from,
  orderable = true,
}: {
  dish: DishView;
  /** The restaurant's name, for lists that mix kitchens. */
  from?: string;
  /** False when the kitchen is closed or outside the delivery area. */
  orderable?: boolean;
}) {
  const { add, pendingDish } = useTwiggy();
  const busy = pendingDish === dish.id;
  const blocked = dish.safe_for_you === false;

  return (
    <li className="flex items-center gap-3 py-2.5">
      <Plate dish={dish.name} className="size-11" dim={blocked} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[15px] leading-snug font-medium text-smoke-50">
          <VegMark type={dish.veg_type} />
          <span className={blocked ? "text-smoke-400 line-through decoration-chilli-400/70" : ""}>{dish.name}</span>
          <Spice level={dish.spice_level} />
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-smoke-400">
          {from && <span className="text-smoke-300">{from}</span>}
          <span className="inline-flex items-center gap-1">
            <Star className="size-3 fill-brass-400 text-brass-400" aria-hidden />
            {dish.rating.toFixed(1)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3" aria-hidden />
            {minutes(dish.eta_minutes)}
          </span>
          {dish.allergens.length > 0 && (
            <span>contains {dish.allergens.map((a) => allergenLabel(a).toLowerCase()).join(", ")}</span>
          )}
        </p>
        {blocked && dish.blocked_reasons?.[0] && (
          <p className="mt-0.5 text-xs text-chilli-400">{dish.blocked_reasons[0].message}</p>
        )}
      </div>
      <span className="font-mono text-sm font-semibold text-brass-300 tabular-nums">{rupees(dish.price)}</span>
      {blocked || !orderable ? (
        <span className="w-[4.25rem] text-center text-[11px] font-semibold tracking-wide text-smoke-500 uppercase">
          {blocked ? "Blocked" : "Closed"}
        </span>
      ) : (
        <button
          type="button"
          onClick={() => add({ id: dish.id, name: dish.name })}
          disabled={busy}
          aria-label={`Add ${dish.name} to the cart`}
          className="inline-flex h-8 w-[4.25rem] cursor-pointer items-center justify-center gap-1 rounded-lg border border-saffron-500/60 text-sm font-semibold text-saffron-400 transition hover:bg-saffron-500 hover:text-night-950 disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <Plus className="size-4" aria-hidden />
          )}
          Add
        </button>
      )}
    </li>
  );
}
