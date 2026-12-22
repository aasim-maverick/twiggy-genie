"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, api, messageOf } from "../lib/api";
import type { Route } from "../lib/live";
import type { CartView, OrderView, ReorderView, TrackingView } from "../lib/types";
import { Button, Dialog } from "../ui/kit";
import { useToast } from "../ui/toast";

/**
 * The live cart and the live order, shared by the chat and the side panel.
 *
 * Both are read from the REST API, never guessed from what Genie said. When a
 * tool call finishes in the chat, the chat calls `refreshCart`; when you tap
 * "+" in the panel, the panel calls the API directly. Either way there is one
 * cart, on the server, and this is its mirror.
 *
 * An order that is on its way is not asked about, it is listened to: the
 * browser opens an EventSource on /api/orders/{id}/events and the server
 * pushes each status change and the rider's position as they happen. If the
 * stream cannot be kept open (an old browser, a proxy that buffers), it falls
 * back to asking every few seconds, so tracking degrades instead of stopping.
 */

interface DishRef {
  id: string;
  name: string;
}

interface TwiggyValue {
  cart: CartView | null;
  /** The order being tracked: the most recent one, while it is recent. */
  order: OrderView | null;
  /** Restaurant, door and rider for the tracked order, once the stream has sent them. */
  route: Route | null;
  /** How the tracked order is being followed right now. */
  connection: "idle" | "live" | "polling";
  /** When the tracked order should arrive, on this device's clock. */
  deliveryAt: number | null;
  /** Refill the cart from a past order without involving Genie. */
  reorder: (input?: { order_id?: string; restaurant?: string }) => Promise<ReorderView | null>;
  /** The dish id a cart request is in flight for, if any. */
  pendingDish: string | null;
  refreshCart: () => Promise<void>;
  refreshOrder: () => Promise<void>;
  add: (dish: DishRef, quantity?: number) => Promise<void>;
  setQuantity: (dish: DishRef, quantity: number) => Promise<void>;
  clear: () => Promise<void>;
  cancelOrder: () => Promise<void>;
  dismissOrder: () => void;
  /** Called after an order is placed outside the chat. */
  orderPlaced: (order: OrderView) => void;
}

const TwiggyContext = createContext<TwiggyValue | null>(null);

const FINAL = new Set(["DELIVERED", "CANCELLED"]);
const POLL_MS = 4000;
/** Failed connection attempts in a row before giving up on the stream and polling instead. */
const STREAM_ATTEMPTS = 4;
/** A finished order stays on screen this long, then makes room for the cart. */
const KEEP_FINISHED_MS = 10 * 60 * 1000;

const isRecent = (order: OrderView) => {
  if (!FINAL.has(order.status)) return true;
  const ended = new Date(order.cancelled_at ?? order.estimated_delivery_at).getTime();
  return Date.now() - ended < KEEP_FINISHED_MS;
};

export function TwiggyProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [cart, setCart] = useState<CartView | null>(null);
  const [order, setOrderState] = useState<OrderView | null>(null);
  const [tracked, setTracked] = useState<{ orderId: string; route: Route } | null>(null);
  const [deliveryAt, setDeliveryAt] = useState<number | null>(null);
  /** The order whose stream could not be kept open; that order is polled instead. A new order tries again. */
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [pendingDish, setPendingDish] = useState<string | null>(null);
  const [replace, setReplace] = useState<{ dish: DishRef; quantity: number; message: string } | null>(null);
  const dismissed = useRef<string | null>(null);

  /**
   * Every copy of the order, from any source, comes through here. The server says how many seconds are
   * left; adding that to this device's clock gives a deadline the countdown can run against between
   * pushes, without trusting the device's idea of the time of day.
   */
  const setOrder = useCallback((next: OrderView | null) => {
    setOrderState(next);
    setDeliveryAt(next && next.seconds_until_delivery > 0 ? Date.now() + next.seconds_until_delivery * 1000 : null);
  }, []);

  const refreshCart = useCallback(async () => {
    try {
      setCart(await api.cart());
    } catch {
      /* keep showing the last known cart; the next refresh will catch up */
    }
  }, []);

  const refreshOrder = useCallback(async () => {
    try {
      const [latest] = await api.orders(1);
      setOrder(latest && latest.order_id !== dismissed.current && isRecent(latest) ? latest : null);
    } catch {
      /* same as above */
    }
  }, [setOrder]);

  // First load: read the cart and the latest order once.
  useEffect(() => {
    let cancelled = false;
    api
      .cart()
      .then((c) => !cancelled && setCart(c))
      .catch(() => undefined);
    api
      .orders(1)
      .then(([latest]) => !cancelled && setOrder(latest && isRecent(latest) ? latest : null))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [setOrder]);

  const orderId = order?.order_id;
  const active = order ? !FINAL.has(order.status) : false;
  const streamFailed = orderId !== undefined && failedFor === orderId;

  // While an order is on its way, listen. The server pushes `snapshot` at once, `status` at every
  // change, `rider` every two seconds on the road and `end` when it is over. A connection lasts
  // under a minute (serverless functions have a time limit); EventSource reconnects by itself.
  useEffect(() => {
    if (!orderId || !active || streamFailed) return;
    if (!("EventSource" in window)) {
      const t = setTimeout(() => setFailedFor(orderId), 0);
      return () => clearTimeout(t);
    }
    const source = new EventSource(api.orderEventsUrl(orderId));
    let failures = 0;
    const onView = (event: MessageEvent<string>) => {
      failures = 0;
      const view = JSON.parse(event.data) as TrackingView;
      setOrder(view.order);
      setTracked({ orderId: view.order.order_id, route: view.route });
    };
    source.addEventListener("snapshot", onView);
    source.addEventListener("status", onView);
    source.addEventListener("rider", (event: MessageEvent<string>) => {
      const rider = JSON.parse(event.data) as NonNullable<Route["rider"]> & {
        order_id: string;
        seconds_until_delivery: number;
      };
      setTracked((prev) =>
        prev && prev.orderId === rider.order_id
          ? {
              ...prev,
              route: {
                ...prev.route,
                rider: { progress: rider.progress, lat: rider.lat, lng: rider.lng, km_left: rider.km_left },
              },
            }
          : prev,
      );
      setDeliveryAt(Date.now() + rider.seconds_until_delivery * 1000);
    });
    source.addEventListener("end", () => source.close());
    source.onerror = () => {
      // Also fires when a connection's window simply ends; only repeated failures count.
      if (++failures >= STREAM_ATTEMPTS) {
        source.close();
        setFailedFor(orderId);
      }
    };
    return () => source.close();
  }, [orderId, active, streamFailed, setOrder]);

  // The fallback: ask every few seconds. The status is never stored anywhere; the server
  // derives it from the clock each time, so asking late only means hearing late.
  useEffect(() => {
    if (!orderId || !active || !streamFailed) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      api
        .tracking(orderId)
        .then((view) => {
          setOrder(view.order);
          setTracked({ orderId: view.order.order_id, route: view.route });
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [orderId, active, streamFailed, setOrder]);

  const reorder = useCallback(
    async (input: { order_id?: string; restaurant?: string } = {}) => {
      try {
        const result = await api.reorder(input);
        setCart(result.cart);
        toast.show(
          result.skipped.length ? "blocked" : "ok",
          `Cart refilled from ${result.based_on.restaurant.name}`,
          result.skipped.length
            ? `Left out: ${result.skipped.map((s) => s.name).join(", ")}. Total ₹${result.cart.total.toLocaleString("en-IN")}.`
            : `Total ₹${result.cart.total.toLocaleString("en-IN")}. Nothing is ordered until you check out.`,
        );
        return result;
      } catch (err) {
        toast.show("error", "Could not refill the cart", messageOf(err).replace(/\s*The cart was not changed\.$/, ""));
        return null;
      }
    },
    [toast],
  );

  const add = useCallback(
    async (dish: DishRef, quantity = 1, replaceCart = false) => {
      setPendingDish(dish.id);
      try {
        const change = await api.addToCart(dish.id, quantity, replaceCart);
        setCart(change.cart);
        toast.show("ok", `Added ${dish.name}`, `Cart total ₹${change.cart.total.toLocaleString("en-IN")}`);
      } catch (err) {
        if (err instanceof ApiError && err.code === "CART_RESTAURANT_MISMATCH") {
          setReplace({ dish, quantity, message: err.message });
        } else if (err instanceof ApiError && (err.code === "ALLERGEN_CONFLICT" || err.code === "DIET_VIOLATION")) {
          toast.show("blocked", `${dish.name} was not added`, err.message.replace(/\s*Safe alternatives.*$/, ""));
        } else {
          toast.show("error", `Could not add ${dish.name}`, messageOf(err));
        }
      } finally {
        setPendingDish(null);
      }
    },
    [toast],
  );

  const setQuantity = useCallback(
    async (dish: DishRef, quantity: number) => {
      setPendingDish(dish.id);
      try {
        setCart((await api.setQuantity(dish.id, quantity)).cart);
      } catch (err) {
        toast.show("error", `Could not change ${dish.name}`, messageOf(err));
        void refreshCart();
      } finally {
        setPendingDish(null);
      }
    },
    [toast, refreshCart],
  );

  const clear = useCallback(async () => {
    try {
      setCart((await api.clearCart()).cart);
    } catch (err) {
      toast.show("error", "Could not empty the cart", messageOf(err));
    }
  }, [toast]);

  const cancelOrder = useCallback(async () => {
    if (!orderId) return;
    try {
      setOrder(await api.cancelOrder(orderId));
      toast.show("ok", "Order cancelled", "Nothing will be delivered.");
    } catch (err) {
      toast.show("error", "Could not cancel", messageOf(err));
      void refreshOrder();
    }
  }, [orderId, toast, refreshOrder, setOrder]);

  const dismissOrder = useCallback(() => {
    dismissed.current = orderId ?? null;
    setOrder(null);
  }, [orderId, setOrder]);

  const orderPlaced = useCallback(
    (placed: OrderView) => {
      setOrder(placed);
      void refreshCart();
    },
    [refreshCart, setOrder],
  );

  const route = tracked && tracked.orderId === orderId ? tracked.route : null;
  const connection: TwiggyValue["connection"] = !active ? "idle" : streamFailed ? "polling" : "live";

  const value = useMemo<TwiggyValue>(
    () => ({
      cart,
      order,
      route,
      connection,
      deliveryAt,
      reorder,
      pendingDish,
      refreshCart,
      refreshOrder,
      add,
      setQuantity,
      clear,
      cancelOrder,
      dismissOrder,
      orderPlaced,
    }),
    [
      cart,
      order,
      route,
      connection,
      deliveryAt,
      reorder,
      pendingDish,
      refreshCart,
      refreshOrder,
      add,
      setQuantity,
      clear,
      cancelOrder,
      dismissOrder,
      orderPlaced,
    ],
  );

  return (
    <TwiggyContext.Provider value={value}>
      {children}
      <Dialog open={replace !== null} onClose={() => setReplace(null)} title="Start a new cart?">
        <div className="flex flex-col gap-5">
          <p className="text-smoke-300">
            Your cart has dishes from{" "}
            <strong className="text-smoke-50">{cart?.restaurant?.name ?? "another kitchen"}</strong>. A cart holds one
            kitchen at a time, so adding <strong className="text-smoke-50">{replace?.dish.name}</strong> will empty it
            first.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReplace(null)}>
              Keep my cart
            </Button>
            <Button
              onClick={() => {
                const r = replace;
                setReplace(null);
                if (r) void add(r.dish, r.quantity, true);
              }}
            >
              Start a new cart
            </Button>
          </div>
        </div>
      </Dialog>
    </TwiggyContext.Provider>
  );
}

export function useTwiggy(): TwiggyValue {
  const value = useContext(TwiggyContext);
  if (!value) throw new Error("useTwiggy must be used inside <TwiggyProvider>");
  return value;
}

/**
 * Seconds until the tracked order arrives, ticking every second on this
 * device between the server's pushes. For any other order, the number the
 * server gave with it.
 */
export function useSecondsLeft(order: OrderView, now: number): number {
  const { order: live, deliveryAt } = useTwiggy();
  if (order.status === "DELIVERED" || order.status === "CANCELLED") return 0;
  if (live?.order_id === order.order_id && deliveryAt !== null)
    return Math.max(0, Math.ceil((deliveryAt - now) / 1000));
  return order.seconds_until_delivery;
}
