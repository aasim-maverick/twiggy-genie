"use client";

import { Bike, CheckCheck, CookingPot, PackageCheck, Radio, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { timeOfDay } from "../lib/format";
import { placedOrders, type LiveUpdate } from "../lib/live";
import type { GenieMessage, OrderView } from "../lib/types";
import { RiderMap } from "./RiderMap";
import { useTwiggy } from "./twiggy";

/**
 * Order tracking, pushed into the chat (G3).
 *
 * When the server pushes a status change, a line appears in the conversation
 * at the moment it happened, the way a message from the kitchen would. The
 * lines are derived from the order's own timeline, so they are still there,
 * in the same places, after a reload.
 */

const ICON = {
  ACCEPTED: CheckCheck,
  PREPARING: CookingPot,
  OUT_FOR_DELIVERY: Bike,
  DELIVERED: PackageCheck,
  CANCELLED: XCircle,
  PLACED: CheckCheck,
};

/**
 * The freshest copy of every order placed in this conversation: the tracked
 * one comes from the live stream, the others are fetched once.
 */
export function useChatOrders(messages: GenieMessage[]): Map<string, OrderView> {
  const { order: live } = useTwiggy();
  const ids = placedOrders(messages)
    .map((p) => p.orderId)
    .join(",");
  const [fetched, setFetched] = useState<Record<string, OrderView>>({});

  useEffect(() => {
    let cancelled = false;
    for (const id of ids.split(",").filter(Boolean)) {
      api
        .order(id)
        .then((order) => {
          if (!cancelled) setFetched((prev) => ({ ...prev, [id]: order }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [ids]);

  return useMemo(() => {
    const map = new Map(Object.entries(fetched));
    if (live) map.set(live.order_id, live);
    return map;
  }, [fetched, live]);
}

export function LiveUpdateRow({ update, live }: { update: LiveUpdate; live: boolean }) {
  const { order, route, connection } = useTwiggy();
  const Icon = ICON[update.status];
  const cancelled = update.status === "CANCELLED";
  const tracked = order?.order_id === update.orderId;
  // The map rides along with the newest update of the order being tracked, while it is on the road.
  const showMap = live && tracked && route !== null && update.status === "OUT_FOR_DELIVERY";

  return (
    <div className="animate-rise ml-12 flex max-w-md flex-col gap-2" aria-label={`Order update: ${update.line}`}>
      <div
        className={`flex items-start gap-3 rounded-2xl border px-3.5 py-2.5 ${
          cancelled
            ? "border-chilli-500/30 bg-chilli-500/8"
            : live
              ? "border-mint-400/35 bg-mint-400/8"
              : "border-white/8 bg-night-900/50"
        }`}
      >
        <span
          className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-full ${
            cancelled ? "bg-chilli-500/20 text-chilli-400" : "bg-mint-400/15 text-mint-400"
          }`}
        >
          <Icon className="size-3.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-smoke-50">{update.line}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-smoke-500">
            <span>{timeOfDay(update.at)}</span>
            <span aria-hidden>·</span>
            <span>{update.restaurant}</span>
            {live && tracked && (
              <span className="inline-flex items-center gap-1 text-mint-400">
                <Radio className="size-3 animate-pulse" aria-hidden />
                {connection === "polling" ? "checking every few seconds" : "live"}
              </span>
            )}
          </p>
        </div>
      </div>
      {showMap && <RiderMap route={route} />}
    </div>
  );
}
