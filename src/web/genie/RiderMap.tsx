"use client";

import { Bike, Home, Store } from "lucide-react";
import { layoutRoute, pointOnRoute, type Route } from "../lib/live";

/**
 * The rider on the way from the kitchen to the door.
 *
 * A diagram, not a map: two real coordinates, placed with north up, joined by
 * a curved road. The rider's dot moves along it as the server pushes its
 * position; between pushes a two-second transition carries it, so it glides
 * instead of hopping. No tiles and no map service are involved.
 */

const W = 320;
const H = 150;

/** A few faint "streets", the same for every order, so the picture reads as a place. */
const STREETS = [
  "M -10 38 L 330 22",
  "M -10 96 L 330 116",
  "M 58 -10 L 44 160",
  "M 148 -10 L 162 160",
  "M 246 -10 L 232 160",
  "M -10 132 L 120 160",
  "M 200 -10 L 330 60",
];

export function RiderMap({ route, delivered = false }: { route: Route; delivered?: boolean }) {
  const layout = layoutRoute(route.from, route.to, W, H);
  const progress = delivered ? 1 : (route.rider?.progress ?? 0);
  const rider = pointOnRoute(layout, progress);
  const onTheRoad = route.rider !== null && !delivered;
  // Labels keep off the road: beside the pins when the road runs up and down, above or below them when it runs across.
  const upright = Math.abs(layout.to.y - layout.from.y) > Math.abs(layout.to.x - layout.from.x);
  const label = (p: { x: number; y: number }) =>
    upright
      ? { x: p.x + 17, y: p.y + 3, textAnchor: "start" as const }
      : { x: p.x, y: p.y > H / 2 ? p.y - 16 : p.y + 24, textAnchor: "middle" as const };

  return (
    <figure className="overflow-hidden rounded-2xl border border-white/8 bg-night-950/70">
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={describe(route, delivered)}>
        <g stroke="rgb(255 255 255 / 0.05)" strokeWidth="6" strokeLinecap="round" fill="none">
          {STREETS.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>

        {/* The whole road, then the part already ridden on top of it. */}
        <path
          d={layout.path}
          fill="none"
          stroke="rgb(232 182 83 / 0.28)"
          strokeWidth="3"
          strokeDasharray="2 7"
          strokeLinecap="round"
        />
        <path
          d={layout.path}
          fill="none"
          stroke="rgb(232 182 83)"
          strokeWidth="3"
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray={`${progress} 1`}
          style={{ transition: "stroke-dasharray 2s linear" }}
        />

        <Pin x={layout.from.x} y={layout.from.y} tone="brass">
          <Store x={-7} y={-7} width={14} height={14} strokeWidth={2.2} />
        </Pin>
        <Pin x={layout.to.x} y={layout.to.y} tone="mint">
          <Home x={-7} y={-7} width={14} height={14} strokeWidth={2.2} />
        </Pin>
        <text {...label(layout.from)} className="fill-smoke-300 text-[9px] font-semibold">
          {route.from.name}
        </text>
        <text {...label(layout.to)} className="fill-smoke-300 text-[9px] font-semibold">
          {delivered ? "Delivered" : "You"}
        </text>

        {(onTheRoad || delivered) && (
          <g style={{ transform: `translate(${rider.x}px, ${rider.y}px)`, transition: "transform 2s linear" }}>
            {onTheRoad && (
              <circle
                r="15"
                fill="rgb(255 132 25 / 0.22)"
                className="animate-ping"
                style={{ transformOrigin: "0 0" }}
              />
            )}
            <circle r="11" fill="rgb(255 132 25)" stroke="rgb(12 10 31)" strokeWidth="2" />
            <Bike x={-7} y={-7} width={14} height={14} strokeWidth={2.4} color="rgb(12 10 31)" />
          </g>
        )}
      </svg>
      <figcaption className="flex items-center justify-between gap-3 border-t border-white/6 px-3 py-1.5 text-[11px] text-smoke-400">
        <span>
          {delivered
            ? "At your door"
            : route.rider
              ? `${route.rider.km_left.toFixed(1)} km to go`
              : "Rider leaves when the food is ready"}
        </span>
        <span className="text-smoke-600">{route.distance_km.toFixed(1)} km route</span>
      </figcaption>
    </figure>
  );
}

function Pin({ x, y, tone, children }: { x: number; y: number; tone: "brass" | "mint"; children: React.ReactNode }) {
  const fill = tone === "brass" ? "rgb(232 182 83)" : "rgb(63 201 139)";
  return (
    <g transform={`translate(${x} ${y})`} color="rgb(12 10 31)">
      <circle r="12" fill={fill} stroke="rgb(12 10 31)" strokeWidth="2" />
      {children}
    </g>
  );
}

function describe(route: Route, delivered: boolean): string {
  if (delivered) return `Delivered from ${route.from.name}.`;
  if (!route.rider)
    return `Route from ${route.from.name} to your address, ${route.distance_km.toFixed(1)} kilometres. The rider has not left yet.`;
  return `The rider is ${Math.round(route.rider.progress * 100)} percent of the way from ${route.from.name}, ${route.rider.km_left.toFixed(1)} kilometres to go.`;
}
