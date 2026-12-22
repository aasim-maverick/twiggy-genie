"use client";

import { Clock, Info, Minus, Plus, Radio, ShieldAlert, Sparkles, Trash2, Users, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, api, messageOf } from "../lib/api";
import { clock, minutes, plural, rupees, statusLabel } from "../lib/format";
import type { CartItem, CartView, GroupSummaryView, OrderView, PreviewView } from "../lib/types";
import { Button, Dialog, Ornament, Spice, Spinner, VegMark } from "../ui/kit";
import { useToast } from "../ui/toast";
import { BillCard, StatusTrack, useNow } from "./cards/OrderCards";
import { RiderMap } from "./RiderMap";
import { useSecondsLeft, useTwiggy } from "./twiggy";

/**
 * The side panel: the order on its way (if any) and the cart.
 *
 * It is a plain client of the REST API. The steppers change the cart without
 * involving the model at all, and Genie learns about it at its next turn,
 * because the server tells it the cart's contents every time.
 */

/* --------------------------------- tracker -------------------------------- */

function Tracker({ order }: { order: OrderView }) {
  const { cancelOrder, dismissOrder, route, connection } = useTwiggy();
  const [cancelling, setCancelling] = useState(false);
  const finished = order.status === "DELIVERED" || order.status === "CANCELLED";
  const secondsLeft = useSecondsLeft(order, useNow());

  return (
    <section aria-label="Order tracking" className="panel rounded-3xl p-4">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
            {!finished && <span className="size-2 animate-pulse rounded-full bg-mint-400" aria-hidden />}
            {finished ? statusLabel(order.status) : "Live order"}
            {!finished && (
              <span
                className="inline-flex items-center gap-1 font-normal tracking-normal text-mint-400 normal-case"
                title={
                  connection === "polling"
                    ? "The live connection could not be kept open, so the app is asking the server every few seconds."
                    : "Updates are pushed by the server as they happen."
                }
              >
                <Radio className="size-3" aria-hidden />
                {connection === "polling" ? "checking" : "pushed live"}
              </span>
            )}
          </p>
          <h3 className="mt-1 truncate font-display text-xl text-brass-300">{order.restaurant.name}</h3>
          <p className="truncate text-xs text-smoke-400">
            {order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} · {rupees(order.total)}
          </p>
        </div>
        {finished && (
          <button
            type="button"
            onClick={dismissOrder}
            aria-label="Hide this order"
            className="cursor-pointer rounded-lg p-1 text-smoke-500 hover:bg-white/5 hover:text-smoke-100"
          >
            <X className="size-4" />
          </button>
        )}
      </header>

      <div className="mt-4">
        <StatusTrack order={order} />
      </div>

      {route && order.status !== "CANCELLED" && (
        <div className="mt-4">
          <RiderMap route={route} delivered={order.status === "DELIVERED"} />
        </div>
      )}

      <div className="mt-4 flex items-center justify-between gap-3 border-t border-white/6 pt-3">
        {order.status === "CANCELLED" ? (
          <p className="text-sm text-smoke-300">Cancelled. Nothing will be delivered.</p>
        ) : order.status === "DELIVERED" ? (
          <p className="text-sm text-smoke-300">Delivered. Khana garam hai!</p>
        ) : (
          <p className="text-sm text-smoke-300">
            <span className="block text-smoke-100">{order.status_message}</span>
            <span className="font-mono text-2xl font-semibold text-brass-300 tabular-nums">
              {clock(secondsLeft)}
            </span>{" "}
            <span className="text-xs text-smoke-500">to your door</span>
          </p>
        )}
        {order.can_cancel && (
          <Button
            variant="danger"
            size="sm"
            busy={cancelling}
            onClick={async () => {
              setCancelling(true);
              await cancelOrder();
              setCancelling(false);
            }}
          >
            Cancel
          </Button>
        )}
      </div>
      {!finished && (
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-smoke-600">
          <Info className="size-3" aria-hidden />
          Demo kitchen: the clock runs {order.simulation_speed}× faster than real life.
        </p>
      )}
    </section>
  );
}

/* ---------------------------------- cart ---------------------------------- */

function Stepper({ item }: { item: CartItem }) {
  const { setQuantity, pendingDish } = useTwiggy();
  const busy = pendingDish === item.dish_id;
  const dish = { id: item.dish_id, name: item.name };
  const button =
    "grid size-7 cursor-pointer place-items-center rounded-md text-smoke-300 transition hover:bg-white/10 hover:text-smoke-50 disabled:cursor-wait disabled:opacity-40";
  return (
    <div className="flex items-center rounded-lg border border-night-600 bg-night-900/60">
      <button
        type="button"
        className={button}
        disabled={busy}
        onClick={() => setQuantity(dish, item.quantity - 1)}
        aria-label={item.quantity === 1 ? `Remove ${item.name}` : `One less ${item.name}`}
      >
        {item.quantity === 1 ? <Trash2 className="size-3.5" /> : <Minus className="size-3.5" />}
      </button>
      <span className="w-6 text-center font-mono text-sm font-semibold text-smoke-50 tabular-nums" aria-live="polite">
        {item.quantity}
      </span>
      <button
        type="button"
        className={button}
        disabled={busy || item.quantity >= 50}
        onClick={() => setQuantity(dish, item.quantity + 1)}
        aria-label={`One more ${item.name}`}
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}

function BudgetMeter({ cart }: { cart: CartView }) {
  const { limit, within_budget, over_by } = cart.budget;
  if (limit === null) return null;
  const pct = Math.min(100, (cart.total / limit) * 100);
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-smoke-400">
          {cart.budget.source === "profile" ? "Your budget" : "Budget for this order"}
        </span>
        <span className={within_budget ? "text-smoke-300" : "font-semibold text-chilli-400"}>
          {within_budget
            ? `${rupees(limit - cart.total)} left of ${rupees(limit)}`
            : `${rupees(over_by)} over ${rupees(limit)}`}
        </span>
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-night-700"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(cart.total, limit)}
        aria-label="Budget used"
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ${
            within_budget ? "bg-linear-to-r from-brass-500 to-brass-300" : "bg-chilli-500"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Cart notices are written for whichever assistant reads the cart ("tell the
 * user before going further"). Here the reader IS the user, so the two money
 * notices are said directly and the rest lose their stage directions.
 */
function noticeForPeople(notice: { code: string; message: string }, cart: CartView): string {
  const twice = "You will be asked twice before it is placed.";
  if (notice.code === "OVER_BUDGET" && cart.budget.limit !== null) {
    return `${rupees(cart.budget.over_by)} over your ${rupees(cart.budget.limit)} budget. ${twice}`;
  }
  if (notice.code === "HIGH_VALUE") return `Above ₹2,000. ${twice}`;
  return notice.message.replace(/\s*Tell the user[^.]*\./g, "").trim();
}

function EmptyCart() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <svg viewBox="0 0 120 120" className="size-24 text-brass-500/50" aria-hidden>
        <circle cx="60" cy="60" r="52" fill="none" stroke="currentColor" strokeWidth="2.5" />
        <circle cx="60" cy="60" r="43" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="2 5" />
        <circle cx="42" cy="46" r="11" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle cx="78" cy="46" r="11" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle cx="60" cy="78" r="13" fill="none" stroke="currentColor" strokeWidth="2" />
      </svg>
      <p className="font-display text-xl text-smoke-100">Your thali is empty</p>
      <p className="text-sm text-smoke-400">Ask Genie for something, or tap Add on any dish it shows you.</p>
    </div>
  );
}

function Cart({
  cart,
  genieBusy,
  onAskGenie,
}: {
  cart: CartView;
  genieBusy: boolean;
  onAskGenie: (text: string) => void;
}) {
  const { clear } = useTwiggy();
  const [checkout, setCheckout] = useState(false);
  const blocking = cart.notices.filter((n) => n.code !== "OVER_BUDGET" && n.code !== "HIGH_VALUE");

  return (
    <>
      <header className="px-4 pt-4">
        <p className="text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">From</p>
        <h3 className="font-display text-xl leading-tight text-brass-300">{cart.restaurant?.name}</h3>
        {cart.delivery && (
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-smoke-400">
            <Clock className="size-3" aria-hidden />
            about {minutes(cart.delivery.eta_minutes)} to {cart.delivery.to.area ?? cart.delivery.to.city}
          </p>
        )}
      </header>

      <ul className="flex-1 divide-y divide-white/5 overflow-y-auto px-4 py-2">
        {cart.items.map((item) => (
          <li key={item.dish_id} className="flex items-center gap-3 py-3">
            <VegMark type={item.veg_type} className="self-start mt-1" />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-x-2 text-sm leading-snug font-medium text-smoke-50">
                {item.name}
                <Spice level={item.spice_level} />
              </p>
              <p className="font-mono text-xs text-smoke-500 tabular-nums">
                {rupees(item.unit_price)} each
                {!item.safe_for_you && (
                  <span className="ml-2 font-sans font-semibold text-chilli-400">not safe for you</span>
                )}
              </p>
            </div>
            <Stepper item={item} />
            <span className="w-14 text-right font-mono text-sm font-semibold text-smoke-100 tabular-nums">
              {rupees(item.line_total)}
            </span>
          </li>
        ))}
      </ul>

      <footer className="flex flex-col gap-3 border-t border-white/6 p-4">
        <BudgetMeter cart={cart} />
        {cart.notices.map((n) => (
          <p key={n.code} className="flex items-start gap-2 text-xs text-saffron-300">
            <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            {noticeForPeople(n, cart)}
          </p>
        ))}
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-smoke-400">{plural(cart.item_count, "item")} · no delivery fee</span>
          <span className="font-mono text-2xl font-bold text-brass-shine tabular-nums">{rupees(cart.total)}</span>
        </div>
        <Button size="lg" disabled={genieBusy || blocking.length > 0} onClick={() => onAskGenie("Preview my order")}>
          <Sparkles className="size-4" aria-hidden />
          Ask Genie for the bill
        </Button>
        <StartGroup />
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setCheckout(true)}
            disabled={blocking.length > 0}
            className="cursor-pointer text-sm text-smoke-400 underline-offset-4 hover:text-brass-300 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            Check out without Genie
          </button>
          <button
            type="button"
            onClick={() => clear()}
            className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-smoke-500 hover:text-chilli-400"
          >
            <Trash2 className="size-3.5" aria-hidden />
            Empty
          </button>
        </div>
      </footer>

      <Checkout open={checkout} onClose={() => setCheckout(false)} />
    </>
  );
}

/* ----------------------------- manual checkout ---------------------------- */

/**
 * Ordering without the model: the same two steps Genie takes, by hand.
 * Preview returns a confirmation id; placing needs it; a large or over-budget
 * order is refused once and needs a second, explicit yes. The rules live in
 * the API, so this screen could not skip them if it tried.
 */
function Checkout({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Your bill">
      {open && <CheckoutFlow onClose={onClose} />}
    </Dialog>
  );
}

function CheckoutFlow({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { orderPlaced } = useTwiggy();
  const [preview, setPreview] = useState<PreviewView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
  const [second, setSecond] = useState<{ code: string; message: string } | null>(null);

  // Opening the dialog asks the server for a preview: that is what creates the confirmation id.
  useEffect(() => {
    let cancelled = false;
    api
      .preview()
      .then((p) => !cancelled && setPreview(p))
      .catch((err) => !cancelled && setError(messageOf(err)));
    return () => {
      cancelled = true;
    };
  }, []);

  async function place() {
    if (!preview) return;
    setPlacing(true);
    setError(null);
    try {
      const order = await api.placeOrder(preview.confirmation_id, second?.code);
      orderPlaced(order);
      toast.show("ok", "Order placed", `${order.restaurant.name} · arriving in about ${minutes(order.eta_minutes)}`);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "RECONFIRMATION_REQUIRED") {
        setSecond({
          code: String(err.details.reconfirmation_code ?? ""),
          message: err.message.replace(/^NOT PLACED YET\.\s*/, "").replace(/\s*Ask the user again[\s\S]*$/, ""),
        });
      } else {
        setError(messageOf(err));
      }
    } finally {
      setPlacing(false);
    }
  }

  if (error && !preview) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-chilli-400">{error}</p>
        <Button variant="ghost" onClick={onClose} className="self-end">
          Close
        </Button>
      </div>
    );
  }
  if (!preview) return <Spinner label="Writing up the bill…" />;

  return (
    <div className="flex flex-col gap-4">
      <BillCard data={preview} state="awaiting" />
      {second && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-saffron-500/45 bg-saffron-500/10 px-3 py-2.5 text-sm text-saffron-300"
        >
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <strong className="text-smoke-50">Not placed yet.</strong> {second.message} Are you sure?
          </span>
        </p>
      )}
      {error && <p className="text-sm text-chilli-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Not yet
        </Button>
        <Button busy={placing} onClick={place}>
          {second ? "Yes, I am sure. Place it" : "Yes, place it"}
        </Button>
      </div>
    </div>
  );
}

/* --------------------------------- the tray -------------------------------- */

/* ------------------------------- group orders ------------------------------ */

/**
 * Turns the cart into a group order: the dishes in it become the host's share,
 * and the page that opens has a link to send to friends.
 */
function StartGroup() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="brass"
      busy={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const group = await api.createGroup();
          router.push(group.share_path);
        } catch (err) {
          toast.show("error", "Could not start a group order", messageOf(err));
          setBusy(false);
        }
      }}
    >
      <Users className="size-4" aria-hidden />
      Order with friends
    </Button>
  );
}

/** Group orders that are still open, so a host or a guest can find their way back to one. */
function OpenGroups() {
  const [groups, setGroups] = useState<GroupSummaryView[]>([]);
  useEffect(() => {
    let cancelled = false;
    api
      .groups()
      .then((all) => !cancelled && setGroups(all.filter((g) => g.status === "open")))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  if (groups.length === 0) return null;
  return (
    <section aria-label="Open group orders" className="panel rounded-3xl p-3">
      <ul className="flex flex-col gap-2">
        {groups.slice(0, 2).map((g) => (
          <li key={g.code}>
            <Link
              href={g.share_path}
              className="flex items-center gap-3 rounded-2xl px-2 py-1.5 transition hover:bg-white/5"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-rani-500/18 text-rani-400">
                <Users className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-semibold tracking-[0.2em] text-rani-400 uppercase">
                  Group order · {g.is_host ? "you host" : `with ${g.host_name}`}
                </span>
                <span className="block truncate text-sm text-smoke-100">
                  {g.restaurant_name} · {g.member_count} {g.member_count === 1 ? "person" : "people"} ·{" "}
                  {rupees(g.total)}
                </span>
              </span>
              <span className="shrink-0 text-sm font-semibold text-saffron-400">Open</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Tray({ genieBusy, onAskGenie }: { genieBusy: boolean; onAskGenie: (text: string) => void }) {
  const { cart, order } = useTwiggy();
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      {order && <Tracker order={order} />}
      <OpenGroups />
      <section aria-label="Your cart" className="panel flex min-h-0 flex-1 flex-col rounded-3xl">
        <div className="flex items-center justify-between px-4 pt-4">
          <h2 className="font-display text-2xl text-smoke-50">Your thali</h2>
          {cart && !cart.is_empty && (
            <span className="rounded-full bg-saffron-500 px-2 py-0.5 text-xs font-bold text-night-950">
              {cart.item_count}
            </span>
          )}
        </div>
        <Ornament className="px-4 pt-2" />
        {cart === null ? (
          <div className="flex flex-col gap-3 p-4">
            <div className="skeleton h-5 w-2/3" />
            <div className="skeleton h-12" />
            <div className="skeleton h-12" />
          </div>
        ) : cart.is_empty ? (
          <EmptyCart />
        ) : (
          <Cart cart={cart} genieBusy={genieBusy} onAskGenie={onAskGenie} />
        )}
      </section>
    </div>
  );
}
