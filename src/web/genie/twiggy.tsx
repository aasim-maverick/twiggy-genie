"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, api, messageOf } from "../lib/api";
import type { CartView, OrderView } from "../lib/types";
import { Button, Dialog } from "../ui/kit";
import { useToast } from "../ui/toast";

/**
 * The live cart and the live order, shared by the chat and the side panel.
 *
 * Both are read from the REST API, never guessed from what Genie said. When a
 * tool call finishes in the chat, the chat calls `refreshCart`; when you tap
 * "+" in the panel, the panel calls the API directly. Either way there is one
 * cart, on the server, and this is its mirror.
 */

interface DishRef {
  id: string;
  name: string;
}

interface TwiggyValue {
  cart: CartView | null;
  /** The order being tracked: the most recent one, while it is recent. */
  order: OrderView | null;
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
const POLL_MS = 2500;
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
  const [order, setOrder] = useState<OrderView | null>(null);
  const [pendingDish, setPendingDish] = useState<string | null>(null);
  const [replace, setReplace] = useState<{ dish: DishRef; quantity: number; message: string } | null>(null);
  const dismissed = useRef<string | null>(null);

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
  }, []);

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
  }, []);

  // While an order is on its way, ask the server where it is every few seconds.
  // The status is never stored anywhere: the server derives it from the clock each time.
  const orderId = order?.order_id;
  const active = order ? !FINAL.has(order.status) : false;
  useEffect(() => {
    if (!orderId || !active) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      api
        .order(orderId)
        .then(setOrder)
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [orderId, active]);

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
  }, [orderId, toast, refreshOrder]);

  const dismissOrder = useCallback(() => {
    dismissed.current = orderId ?? null;
    setOrder(null);
  }, [orderId]);

  const orderPlaced = useCallback(
    (placed: OrderView) => {
      setOrder(placed);
      void refreshCart();
    },
    [refreshCart],
  );

  const value = useMemo<TwiggyValue>(
    () => ({
      cart,
      order,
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
