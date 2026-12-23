"use client";

import { Bike, CheckCheck, CookingPot, MapPin, PackageCheck, ReceiptText, ShieldAlert, Timer } from "lucide-react";
import { useEffect, useState } from "react";
import { clock, minutes, rupees, statusLabel, timeOfDay } from "../../lib/format";
import { cartSignature, type Card } from "../../lib/trace";
import type { OrderStatus, OrderView, PreviewView } from "../../lib/types";
import { PlateStack } from "../../brand/Food";
import { VegMark } from "../../ui/kit";
import { useSecondsLeft, useTwiggy } from "../twiggy";

/** The cards about money and delivery: the bill, the second-confirmation notice, and the order. */

/** The current time, re-read every `intervalMs`, for countdowns. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/* --------------------------------- bill ---------------------------------- */

export type BillState = "awaiting" | "placed" | "expired" | "changed" | "old";
/** Where a bill sits in the conversation: the newest thing shown, one that was confirmed, or one that was replaced. */
export type BillFate = "latest" | "placed" | "old";

/**
 * Whether a bill can still be said yes to. The server is the judge (it checks
 * the confirmation id, its age and the cart on every place_order); this only
 * decides what the card says and whether the Yes button is offered.
 */
export function useBillState(data: PreviewView, fate: BillFate): BillState {
  const { cart } = useTwiggy();
  const now = useNow();
  if (fate !== "latest") return fate;
  if (new Date(data.expires_at).getTime() <= now) return "expired";
  if (cart && cartSignature(cart.items) !== cartSignature(data.order.items)) return "changed";
  return "awaiting";
}

const STAMP: Record<Exclude<BillState, "awaiting">, { text: string; colour: string }> = {
  placed: { text: "Placed", colour: "#1f8a5b" },
  expired: { text: "Expired", colour: "#8a7350" },
  changed: { text: "Cart changed", colour: "#c0392b" },
  old: { text: "Superseded", colour: "#8a7350" },
};

export function BillCard({ data, state }: { data: PreviewView; state: BillState }) {
  const now = useNow();
  const order = data.order;
  const left = (new Date(data.expires_at).getTime() - now) / 1000;
  const budget = order.budget;
  const stamp = state === "awaiting" ? null : STAMP[state];

  return (
    <section
      aria-label="Order preview"
      className={`paper torn-bottom animate-rise relative max-w-md rounded-t-xl px-5 pt-4 font-mono text-[13px] shadow-[0_24px_50px_-20px_rgb(0_0_0/0.8)] ${
        state === "awaiting" || state === "placed" ? "" : "opacity-75 saturate-50"
      }`}
    >
      <header className="flex items-baseline justify-between text-[11px] tracking-[0.22em] text-ink-500 uppercase">
        <span>Twiggy</span>
        <span>{state === "placed" ? "Bill · paid" : "Bill · not placed yet"}</span>
      </header>
      <h4 className="mt-2 font-display text-2xl leading-tight text-ink-900">{order.restaurant?.name}</h4>
      <p className="text-xs text-ink-700">
        {order.restaurant?.cuisine}
        {order.delivery ? ` · about ${minutes(order.delivery.eta_minutes)}` : ""}
      </p>

      <ul className="mt-3 border-y border-dashed border-ink-500/50 py-2.5">
        {order.items.map((item) => (
          <li key={item.dish_id} className="flex items-baseline py-0.5">
            <span className="mr-2 translate-y-0.5">
              <VegMark type={item.veg_type} />
            </span>
            <span className="font-semibold">
              {item.quantity} × {item.name}
            </span>
            <span className="leader" />
            <span className="tabular-nums">{rupees(item.line_total)}</span>
          </li>
        ))}
      </ul>

      <dl className="mt-2.5 flex flex-col gap-0.5">
        <div className="flex items-baseline text-ink-700">
          <dt>Delivery and taxes</dt>
          <span className="leader" />
          <dd className="tabular-nums">{rupees(order.delivery_fee)}</dd>
        </div>
        <div className="mt-1 flex items-baseline text-lg font-bold text-ink-900">
          <dt>TOTAL</dt>
          <span className="leader" />
          <dd className="tabular-nums">{rupees(order.total)}</dd>
        </div>
        {budget.limit !== null && (
          <div
            className={`flex items-baseline text-xs ${budget.within_budget ? "text-ink-700" : "font-bold text-[#b3261e]"}`}
          >
            <dt>{budget.source === "profile" ? "Your budget" : "Budget for this order"}</dt>
            <span className="leader" />
            <dd className="tabular-nums">
              {rupees(budget.limit)} ·{" "}
              {budget.within_budget
                ? `${rupees(budget.limit - order.total)} to spare`
                : `${rupees(budget.over_by)} over`}
            </dd>
          </div>
        )}
      </dl>

      {order.delivery && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-ink-700">
          <MapPin className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            Deliver to{" "}
            <strong className="text-ink-900">
              {[order.delivery.to.line, order.delivery.to.area, order.delivery.to.city].filter(Boolean).join(", ")}
            </strong>
            , from your profile.
          </span>
        </p>
      )}

      {data.needs_second_confirmation && (
        <p className="mt-2.5 flex items-start gap-1.5 rounded-md border border-[#b3261e]/40 bg-[#b3261e]/8 px-2.5 py-1.5 text-xs font-semibold text-[#8f1d17]">
          <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            Needs two yeses:{" "}
            {data.second_confirmation_reasons
              .map((r) => (r === "HIGH_VALUE" ? "the total is above ₹2,000" : "it is over your budget"))
              .join(" and ")}
            .
          </span>
        </p>
      )}

      <footer className="mt-3 flex items-center justify-between gap-3 text-[11px] text-ink-500">
        <span className="inline-flex items-center gap-1.5">
          <Timer className="size-3.5" aria-hidden />
          {state === "awaiting"
            ? `Waiting for your yes · valid for ${clock(left)}`
            : state === "placed"
              ? "You said yes. This order was placed."
              : state === "expired"
                ? "This preview has expired. Ask for a fresh one."
                : state === "changed"
                  ? "The cart changed after this preview. Ask for a fresh one."
                  : "An older preview."}
        </span>
        <span title="The confirmation id. place_order is refused without it.">#{data.confirmation_id.slice(-6)}</span>
      </footer>

      {stamp && (
        <span
          aria-hidden
          className="animate-stamp pointer-events-none absolute top-10 right-4 rounded-md border-[3px] px-2.5 py-1 font-sans text-sm font-extrabold tracking-[0.2em] uppercase"
          style={{ color: stamp.colour, borderColor: stamp.colour }}
        >
          {stamp.text}
        </span>
      )}
    </section>
  );
}

/* --------------------------- second confirmation -------------------------- */

export function ReconfirmCard({ card }: { card: Extract<Card, { kind: "reconfirm" }> }) {
  const why = card.reasons.map((r) =>
    r === "HIGH_VALUE"
      ? "it is above ₹2,000"
      : card.limit !== null
        ? `it is over your ${rupees(card.limit)} budget`
        : "it is over your budget",
  );
  return (
    <section className="panel animate-rise flex max-w-md items-start gap-3 rounded-2xl border-saffron-500/50 p-4">
      <ShieldAlert className="mt-0.5 size-5 shrink-0 text-saffron-400" aria-hidden />
      <div>
        <h4 className="font-semibold text-smoke-50">Not placed yet: one more yes needed</h4>
        <p className="mt-1 text-sm text-smoke-300">
          This order comes to <strong className="text-brass-300">{rupees(card.total)}</strong>
          {why.length > 0 ? `, and ${why.join(" and ")}` : ""}. Twiggy asks twice before spending that much.
        </p>
      </div>
    </section>
  );
}

/* --------------------------------- order --------------------------------- */

const STAGES: Array<{ status: OrderStatus; icon: typeof Bike }> = [
  { status: "PLACED", icon: ReceiptText },
  { status: "ACCEPTED", icon: CheckCheck },
  { status: "PREPARING", icon: CookingPot },
  { status: "OUT_FOR_DELIVERY", icon: Bike },
  { status: "DELIVERED", icon: PackageCheck },
];

/** The five stages of an order as a row of lamps that light up one by one. */
export function StatusTrack({ order, compact = false }: { order: OrderView; compact?: boolean }) {
  const cancelled = order.status === "CANCELLED";
  const reached = new Map(order.timeline.map((t) => [t.status, t]));
  const current = STAGES.findLastIndex((s) => reached.get(s.status)?.reached);
  return (
    <ol className="flex items-start" aria-label={`Order status: ${statusLabel(order.status)}`}>
      {STAGES.map((stage, i) => {
        const done = i <= current;
        const isCurrent = i === current && !cancelled && order.status !== "DELIVERED";
        const Icon = stage.icon;
        return (
          <li key={stage.status} className="relative flex flex-1 flex-col items-center gap-1.5 text-center">
            {i > 0 && (
              <span
                aria-hidden
                className={`absolute top-4 right-1/2 h-0.5 w-full -translate-y-1/2 transition-colors duration-700 ${
                  done ? (cancelled ? "bg-smoke-600" : "bg-brass-400") : "bg-night-600"
                }`}
              />
            )}
            <span
              className={`relative z-10 grid size-8 place-items-center rounded-full border transition-all duration-700 ${
                done
                  ? cancelled
                    ? "border-smoke-600 bg-night-700 text-smoke-400"
                    : "border-brass-300 bg-brass-400 text-night-950 shadow-[0_0_16px_rgb(232_182_83/0.55)]"
                  : "border-night-600 bg-night-900 text-smoke-600"
              } ${isCurrent ? "scale-110" : ""}`}
            >
              <Icon className={`size-4 ${isCurrent ? "animate-pulse" : ""}`} aria-hidden />
            </span>
            {!compact && (
              <span className={`text-[11px] leading-tight ${done ? "text-smoke-100" : "text-smoke-600"}`}>
                {statusLabel(stage.status)}
                {done && reached.get(stage.status) && (
                  <span className="block text-[10px] text-smoke-500">{timeOfDay(reached.get(stage.status)!.at)}</span>
                )}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function OrderCard({ card }: { card: Extract<Card, { kind: "order" }> }) {
  const { order: live } = useTwiggy();
  // If this is the order being tracked, show its live state rather than the moment the tool returned.
  const order = live && live.order_id === card.data.order_id ? live : card.data;
  const cancelled = order.status === "CANCELLED";
  const delivered = order.status === "DELIVERED";
  const secondsLeft = useSecondsLeft(order, useNow());

  return (
    <section className="panel animate-rise relative max-w-md overflow-hidden rounded-2xl p-4">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
            {card.event === "placed" ? "Order placed" : card.event === "cancelled" ? "Order cancelled" : "Your order"}
          </p>
          <h4 className="mt-1 flex items-center gap-2 font-display text-xl text-brass-300">
            <PlateStack dishes={order.items.map((i) => i.name)} />
            <span className="truncate">{order.restaurant.name}</span>
          </h4>
          <p className="mt-1 text-sm text-smoke-300">
            {order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}
          </p>
        </div>
        <span
          className={`animate-stamp shrink-0 rounded-md border-2 px-2 py-0.5 text-xs font-extrabold tracking-[0.16em] uppercase ${
            cancelled ? "border-chilli-400 text-chilli-400" : "border-mint-400 text-mint-400"
          }`}
        >
          {cancelled ? "Cancelled" : delivered ? "Delivered" : "Placed"}
        </span>
      </header>

      <div className="mt-4">
        <StatusTrack order={order} />
      </div>

      <footer className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-white/5 pt-3 text-sm">
        <span className="text-smoke-300">
          {cancelled
            ? "Nothing will be delivered."
            : delivered
              ? "Delivered. Enjoy your meal!"
              : `${order.status_message} Arriving in about ${clock(secondsLeft)}.`}
        </span>
        <span className="flex items-center gap-3 font-mono text-xs text-smoke-500">
          <span>{order.order_id}</span>
          <span className="text-sm font-semibold text-brass-300">{rupees(order.total)}</span>
        </span>
      </footer>
    </section>
  );
}
