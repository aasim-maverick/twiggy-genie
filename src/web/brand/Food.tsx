import type { ReactNode } from "react";
import { platingFor, platingForCuisine, type FoodArt, type Plating } from "../lib/food";

/**
 * The food itself, drawn.
 *
 * The dataset has names and prices but no pictures, so each dish is a small
 * flat-lay illustration: the plate seen from above, the way food is
 * photographed for a menu. They are plain SVG shapes (no images to load, no
 * gradients with ids to clash when forty plates share a page) in one palette,
 * so a row of them reads as one kitchen's crockery.
 *
 * Which drawing a dish gets is decided in lib/food.ts; this file only draws.
 */

const C = {
  cream: "#fffaf0",
  malai: "#fff3d6",
  rim: "#ead9a6",
  gold: "#e8a33d",
  goldLight: "#f6c56b",
  goldDark: "#b8741a",
  bun: "#dba35c",
  bunDark: "#b97f3c",
  haldi: "#f2c230",
  lemon: "#f6d94e",
  orange: "#e8842a",
  makhani: "#e2662b",
  tomato: "#e0492f",
  chilli: "#a82a1a",
  rogan: "#a8281a",
  brown: "#7a4a22",
  meat: "#b8521f",
  meatDark: "#6e3418",
  choc: "#4a2a17",
  leaf: "#3f9b5b",
  leafLight: "#8fd3a0",
  leafDark: "#2a7443",
  herb: "#5bb56e",
  brass: "#d2982c",
  brassDark: "#a9741b",
  steel: "#d5dbe2",
  steelDark: "#97a1ad",
  wok: "#2b2733",
  china: "#c8372d",
  onion: "#e9b6d2",
  pink: "#ff9a76",
};

const round = (n: number) => Math.round(n * 100) / 100;

type Pt = [number, number, number?];
const pts = (s: string): Pt[] => s.split(" ").map((p) => p.split(",").map(Number) as Pt);

function Dots({ at, r, fill, opacity }: { at: string; r: number; fill: string; opacity?: number }) {
  return (
    <>
      {pts(at).map(([x, y]) => (
        <circle key={`${x},${y}`} cx={x} cy={y} r={r} fill={fill} opacity={opacity} />
      ))}
    </>
  );
}

/** Small squares, each "x,y,rotation": paneer, butter, capsicum. */
function Cubes({ at, size, fill, stroke }: { at: string; size: number; fill: string; stroke?: string }) {
  return (
    <>
      {pts(at).map(([x, y, rot = 0]) => (
        <rect
          key={`${x},${y}`}
          x={x - size / 2}
          y={y - size / 2}
          width={size}
          height={size}
          rx={size * 0.2}
          fill={fill}
          stroke={stroke}
          strokeWidth={stroke ? 0.5 : undefined}
          transform={`rotate(${rot} ${x} ${y})`}
        />
      ))}
    </>
  );
}

/** Little ovals, each "x,y,rotation": chunks of meat, peanuts, leaves. */
function Ovals({ at, rx, ry, fill, stroke }: { at: string; rx: number; ry: number; fill: string; stroke?: string }) {
  return (
    <>
      {pts(at).map(([x, y, rot = 0]) => (
        <ellipse
          key={`${x},${y}`}
          cx={x}
          cy={y}
          rx={rx}
          ry={ry}
          fill={fill}
          stroke={stroke}
          strokeWidth={stroke ? 0.5 : undefined}
          transform={`rotate(${rot} ${x} ${y})`}
        />
      ))}
    </>
  );
}

/** A bowl seen from above: a rim, and whatever is in it. */
function Bowl({
  cx = 24,
  cy = 24,
  r = 15,
  rim = C.brass,
  rimDark = C.brassDark,
  fill,
  children,
}: {
  cx?: number;
  cy?: number;
  r?: number;
  rim?: string;
  rimDark?: string;
  fill: string;
  children?: ReactNode;
}) {
  const wall = Math.max(1.1, r * 0.13);
  return (
    <>
      <circle cx={cx} cy={cy + 0.6} r={r} fill="#000" opacity={0.16} />
      <circle cx={cx} cy={cy} r={r} fill={rimDark} />
      <circle cx={cx} cy={cy} r={r - 0.5} fill={rim} />
      <circle cx={cx} cy={cy} r={r - wall} fill={fill} />
      <circle cx={cx} cy={cy} r={r - wall - 0.5} fill="none" stroke="#000" strokeWidth={1} opacity={0.1} />
      {children}
    </>
  );
}

/** A fluffy heap: rice, puffed rice, upma. */
function Mound({
  cx = 24,
  cy = 24,
  r = 11,
  fill,
  shade,
}: {
  cx?: number;
  cy?: number;
  r?: number;
  fill: string;
  shade: string;
}) {
  const bumps = Array.from({ length: 9 }, (_, i) => {
    const a = (i / 9) * Math.PI * 2;
    // Rounded, because a server and a browser can disagree about the last digit of a sine, and React then complains.
    return [round(cx + Math.cos(a) * r * 0.72), round(cy + Math.sin(a) * r * 0.72)] as const;
  });
  return (
    <>
      <circle cx={cx} cy={cy + 0.8} r={r} fill="#000" opacity={0.12} />
      {bumps.map(([x, y]) => (
        <circle key={`${x.toFixed(2)},${y.toFixed(2)}`} cx={x} cy={y} r={r * 0.42} fill={shade} />
      ))}
      <circle cx={cx} cy={cy} r={r * 0.9} fill={shade} />
      {bumps.map(([x, y]) => (
        <circle key={`i${x.toFixed(2)},${y.toFixed(2)}`} cx={x - 0.35} cy={y - 0.5} r={r * 0.36} fill={fill} />
      ))}
      <circle cx={cx - 0.3} cy={cy - 0.5} r={r * 0.82} fill={fill} />
    </>
  );
}

const swirl = (
  <path
    d="M17.5 25c1-6 9-8 12.5-3.5s-2.5 8-6 5.5"
    stroke={C.malai}
    strokeWidth="1.5"
    strokeLinecap="round"
    fill="none"
    opacity="0.92"
  />
);
const coriander = (at: string) => <Dots at={at} r={0.95} fill={C.herb} />;
const lemonWedge = (x: number, y: number, rot = 0) => (
  <g transform={`rotate(${rot} ${x} ${y})`}>
    <path d={`M${x - 4} ${y}a4 4 0 0 1 8 0z`} fill={C.lemon} stroke="#d9b21f" strokeWidth="0.5" />
    <path d={`M${x} ${y}v-3.2M${x} ${y}l-2.4-2.2M${x} ${y}l2.4-2.2`} stroke="#fff7c2" strokeWidth="0.5" />
  </g>
);
const curryLeaf = (at: string) => <Ovals at={at} rx={2.3} ry={0.9} fill={C.leafDark} />;

/* --------------------------------- the dishes -------------------------------- */

const CURRY: Record<string, { gravy: string; bits: ReactNode }> = {
  "paneer-butter": {
    gravy: C.orange,
    bits: (
      <>
        {swirl}
        <Cubes at="18,19,12 29,18,-20 31,28,30 19,30,-8" size={4.4} fill={C.malai} stroke="#e3c98f" />
        {coriander("24,23 25.5,24.5 23,31 28,22")}
      </>
    ),
  },
  kadai: {
    gravy: "#b8431f",
    bits: (
      <>
        <Cubes at="18,20,15 29,19,-12 25,30,35" size={4.4} fill={C.malai} stroke="#e3c98f" />
        <Ovals at="23,24,30 31,26,-40 18,28,70" rx={2.6} ry={0.9} fill={C.herb} />
        <Ovals at="27,23,-20 21,32,10" rx={2.4} ry={0.9} fill="#f0563a" />
        {coriander("24,17 32,31")}
      </>
    ),
  },
  "butter-chicken": {
    gravy: C.makhani,
    bits: (
      <>
        <Ovals at="18,20,20 29,19,-25 30,29,40 19,30,-10" rx={3.4} ry={2.6} fill={C.meat} stroke="#8f3d15" />
        {swirl}
        {coriander("24,22 25,31 33,24")}
      </>
    ),
  },
  chettinad: {
    gravy: "#8a3414",
    bits: (
      <>
        <Ovals at="18,21,20 29,19,-25 28,29,40 19,30,-10" rx={3.4} ry={2.6} fill="#5e2410" stroke="#3f1608" />
        {curryLeaf("24,24,30 31,25,-50 22,17,80")}
        <path d="M21 33c3 1.5 6 .5 8-1.5" stroke={C.tomato} strokeWidth="1.6" strokeLinecap="round" fill="none" />
        <Dots at="15,25 26,34 33,21" r={0.6} fill="#1d1208" />
      </>
    ),
  },
  rogan: {
    gravy: C.rogan,
    bits: (
      <>
        <path
          d="M14 23a10.5 10.5 0 0 1 12-9"
          stroke="#d8502f"
          strokeWidth="1.4"
          strokeLinecap="round"
          fill="none"
          opacity="0.8"
        />
        <Ovals at="19,21,20 29,20,-25 29,29,40 20,30,-10" rx={3.5} ry={2.7} fill={C.meatDark} stroke="#4a200c" />
        {coriander("24,25 25,17 33,25")}
      </>
    ),
  },
  dal: {
    gravy: "#5a2e16",
    bits: (
      <>
        <Dots at="17,21 31,20 30,30 19,31 25,33 16,26 33,25" r={1.2} fill="#3d1d0c" />
        {swirl}
        <Cubes at="24,23,12" size={4.2} fill="#ffe27a" stroke="#e8c33e" />
        {coriander("29,25 20,27")}
      </>
    ),
  },
};

const BIRYANI_TOP: Record<string, ReactNode> = {
  chicken: <Ovals at="18,19,25 27,17,-20 26,27,50" rx={3.6} ry={2.7} fill={C.meat} stroke="#8f3d15" />,
  mutton: <Ovals at="18,19,25 27,17,-20 26,27,50" rx={3.6} ry={2.8} fill={C.meatDark} stroke="#4a200c" />,
  egg: (
    <>
      <Ovals at="18,19,-20 27,25,30" rx={4} ry={3.2} fill={C.cream} stroke={C.rim} />
      <Dots at="18,19 27,25" r={1.7} fill={C.haldi} />
    </>
  ),
  paneer: <Cubes at="18,19,15 27,17,-20 26,27,40" size={4.4} fill={C.malai} stroke="#e3c98f" />,
  veg: (
    <>
      <Cubes at="18,19,15 27,26,40" size={2.8} fill="#f0843a" />
      <Dots at="26,17 21,27 29,21 16,24" r={1.3} fill={C.herb} />
      <Ovals at="23,21,40" rx={2.6} ry={0.9} fill={C.leaf} />
    </>
  ),
};

const WOK: Record<string, ReactNode> = {
  manchurian: (
    <>
      <Dots at="18,20 28,18 31,27 22,30 24,24" r={3.4} fill="#7c3f18" />
      <Dots at="17,19 27,17 30,26 21,29 23,23" r={1.1} fill="#b56a30" />
    </>
  ),
  "chilli-paneer": (
    <>
      <Cubes at="18,20,15 28,18,-20 30,28,35 21,30,-10" size={4.6} fill="#f3d9a4" stroke="#b9772f" />
      <Cubes at="24,24,20 33,23,50" size={2.8} fill={C.herb} />
      <Cubes at="24,17,40 16,26,10" size={2.6} fill="#f0563a" />
    </>
  ),
  "kung-pao": (
    <>
      <Ovals at="18,20,20 28,18,-25 30,28,40 21,30,-10" rx={3.3} ry={2.5} fill="#a8521f" stroke="#6e3418" />
      <Ovals at="24,24,30 33,23,-40 17,27,70" rx={1.7} ry={1.1} fill="#ecc98a" />
      <path
        d="M22 16c2-1 4-1 5.5 0M26 32c2 .5 4 0 5-1.5"
        stroke={C.china}
        strokeWidth="1.5"
        strokeLinecap="round"
        fill="none"
      />
    </>
  ),
};

function draw({ art, variant }: Plating): ReactNode {
  switch (art) {
    case "dosa":
      return (
        <>
          <Bowl cx={13} cy={13} r={4.8} rim={C.steel} rimDark={C.steelDark} fill={C.cream} />
          <Bowl cx={36} cy={36.5} r={5.2} rim={C.steel} rimDark={C.steelDark} fill={C.orange}>
            <Dots at="35,36 37.5,37.5" r={0.7} fill={C.leafDark} />
          </Bowl>
          <g transform="rotate(-30 24 24)">
            <rect x="6.5" y="19.3" width="35" height="11" rx="5.5" fill="#000" opacity="0.18" />
            <rect
              x="6.5"
              y="18.5"
              width="35"
              height="11"
              rx="5.5"
              fill={variant === "mysore" ? "#dd8a2c" : C.gold}
              stroke={C.goldDark}
              strokeWidth="0.6"
            />
            <rect x="9" y="19.8" width="29" height="3" rx="1.5" fill={C.goldLight} opacity="0.85" />
            <path
              d="M13 26.5h5M22 27h6M32 26.5h4"
              stroke={C.goldDark}
              strokeWidth="0.7"
              strokeLinecap="round"
              opacity="0.7"
            />
            <ellipse cx="40.2" cy="24" rx="2.3" ry="4.9" fill={C.goldDark} />
            <ellipse cx="40.5" cy="24" rx="1.3" ry="3.3" fill={variant === "mysore" ? C.tomato : C.haldi} />
          </g>
        </>
      );
    case "idli":
      return (
        <>
          <Bowl cx={34.5} cy={32.5} r={6.4} rim={C.steel} rimDark={C.steelDark} fill={C.orange}>
            <Dots at="33,31 36.5,33 34,35" r={0.9} fill="#f6c56b" />
            <Dots at="36,30.5 32.5,34" r={0.7} fill={C.leafDark} />
          </Bowl>
          {pts("16.5,17.5 28.5,14.5 21,29.5").map(([x, y]) => (
            <g key={`${x},${y}`}>
              <ellipse cx={x} cy={y + 0.9} rx="6.3" ry="5.9" fill="#000" opacity="0.2" />
              <ellipse cx={x} cy={y} rx="6.3" ry="5.9" fill="#efe6cf" />
              <ellipse cx={x - 0.3} cy={y - 0.5} rx="5.5" ry="5" fill={C.cream} />
              <ellipse cx={x - 1.6} cy={y - 1.8} rx="2.2" ry="1.3" fill="#fff" opacity="0.9" />
            </g>
          ))}
        </>
      );
    case "vada":
      return (
        <>
          <Bowl cx={35} cy={14.5} r={5.4} rim={C.steel} rimDark={C.steelDark} fill={C.cream}>
            <Dots at="34,14 36.5,15.5" r={0.6} fill={C.leafDark} />
          </Bowl>
          {pts("17,19 29.5,30").map(([x, y]) => (
            <g key={`${x},${y}`}>
              <circle cx={x} cy={y + 0.9} r="7.6" fill="#000" opacity="0.2" />
              <circle cx={x} cy={y} r="7.6" fill="#8f5018" />
              <circle cx={x - 0.3} cy={y - 0.4} r="6.8" fill="#bf7a2c" />
              <path
                d={`M${x - 5} ${y - 2}a5.5 5.5 0 0 1 6-3.5`}
                stroke="#e0a352"
                strokeWidth="1.3"
                strokeLinecap="round"
                fill="none"
              />
              <circle cx={x} cy={y} r="2.3" fill="#6b3a10" />
              <circle cx={x + 0.2} cy={y + 0.3} r="1.7" fill={C.leafDark} />
            </g>
          ))}
        </>
      );
    case "upma":
      return (
        <>
          <Mound fill="#f6e6a8" shade="#dcc77f" r={12} />
          <Dots at="19,19 27,17 30,25 22,29 25,23 17,25 29,30" r={0.65} fill="#2a1b08" />
          <Dots at="21,23 28,21 24,30" r={1.2} fill={C.herb} />
          {curryLeaf("23,17,20 31,28,-40")}
          <path
            d="M17 29c1.2-1.5 3-1.5 4 0M27 25c1.2-1.5 3-1.5 4 0"
            stroke="#fff3d6"
            strokeWidth="1.5"
            strokeLinecap="round"
            fill="none"
          />
          <Dots at="26,27 20,20" r={0.9} fill="#f0843a" />
        </>
      );
    case "rice":
      return variant === "lemon" ? (
        <>
          <Mound fill={C.lemon} shade="#d9b930" r={12.5} />
          <Dots at="19,19 27,17 31,25 22,30 25,23 17,26 29,30" r={0.65} fill="#2a1b08" />
          <Ovals at="21,22,30 29,21,-30 25,29,60" rx={1.7} ry={1.1} fill="#e0b56a" stroke="#b98a3c" />
          {curryLeaf("24,17,20 31,29,-40 17,22,70")}
          <path d="M27 26c1.5 1 3 1 4.5 0" stroke={C.tomato} strokeWidth="1.4" strokeLinecap="round" fill="none" />
        </>
      ) : (
        <>
          <Mound fill="#fdf8ea" shade="#e3d9bd" r={12.5} />
          <Ovals
            at="19,19,30 27,17,-40 31,25,70 22,30,10 25,23,-20 17,26,50 29,30,-60 23,26,80 28,21,20"
            rx={1.2}
            ry={0.42}
            fill="#6b4a22"
          />
          {coriander("21,22 22.5,23 29,27 30,28.5 25,18")}
          <Cubes at="24,25,15" size={2.8} fill="#ffe27a" />
        </>
      );
    case "khichdi":
      return (
        <Bowl rim={C.cream} rimDark={C.rim} fill="#e9c44a">
          <path d="M17 24c2-5 9-6 12-2" stroke="#f6dc7c" strokeWidth="2.2" strokeLinecap="round" fill="none" />
          <Dots at="19,29 29,20 31,28 23,19" r={1.2} fill={C.herb} />
          <Cubes at="26,30,20 17,22,40 30,24,10" size={2.3} fill="#f0843a" />
          <Ovals at="22,26,30 27,25,-40 24,32,70 20,20,10" rx={1.1} ry={0.4} fill="#6b4a22" />
          <circle cx="24" cy="24" r="2" fill="#ffe9a0" />
        </Bowl>
      );
    case "biryani":
      return (
        <>
          <Bowl cx={37} cy={36} r={5} rim={C.steel} rimDark={C.steelDark} fill={C.cream}>
            <Dots at="36,35.5 38,37" r={0.7} fill={C.herb} />
          </Bowl>
          <Mound cx={22.5} cy={22.5} r={13} fill="#f3b83f" shade="#cf8f24" />
          <Ovals at="16,24,30 29,23,-20 22,30,60 23,16,10" rx={3} ry={1.6} fill="#fff1cc" />
          <Ovals at="20,22,-40 31,28,30 14,19,70" rx={2.4} ry={1.3} fill={C.orange} />
          {BIRYANI_TOP[variant ?? "veg"] ?? BIRYANI_TOP.veg}
          <path
            d="M14 27c1.5-1.5 3-1.5 4 0M28 31c1.5-1.5 3-1.5 4 0M21 13.5c1.5-1.2 3-1.2 4 0"
            stroke="#6b3a14"
            strokeWidth="0.9"
            strokeLinecap="round"
            fill="none"
          />
          <Ovals at="22,24,40 31,19,-30" rx={2.2} ry={1} fill={C.leaf} />
        </>
      );
    case "curry": {
      const kind = CURRY[variant ?? ""] ?? CURRY["paneer-butter"]!;
      return <Bowl fill={kind.gravy}>{kind.bits}</Bowl>;
    }
    case "paratha":
      return (
        <>
          <circle cx="26" cy="26.5" r="14.5" fill="#b97f3c" />
          <circle cx="26" cy="26" r="14" fill="#dfa856" />
          <circle cx="22" cy="22.8" r="15" fill="#000" opacity="0.18" />
          <circle cx="22" cy="22" r="15" fill="#c98f3d" />
          <circle cx="22" cy="22" r="14.2" fill="#edbf6f" />
          <Ovals at="16,17,30 27,15,-20 30,25,50 19,29,10 23,22,-40 13,24,70" rx={2.6} ry={1.7} fill="#a4672a" />
          <Ovals at="21,14,10 28,30,60 14,19,-30" rx={1.4} ry={0.9} fill="#7a4a1c" />
          <path d="M22 8v28M8 22h28" stroke="#b97f3c" strokeWidth="0.6" opacity="0.5" />
          <Cubes at="22,22,18" size={5.6} fill="#ffe27a" stroke="#e8c33e" />
          <Cubes at="21.3,21.3,18" size={2.4} fill="#fff4b8" />
        </>
      );
    case "bhature":
      return (
        <>
          {pts("17,18,-15 21.5,27.5,20").map(([x, y, rot = 0]) => (
            <g key={`${x},${y}`} transform={`rotate(${rot} ${x} ${y})`}>
              <ellipse cx={x} cy={y + 0.9} rx="10.2" ry="8" fill="#000" opacity="0.18" />
              <ellipse cx={x} cy={y} rx="10.2" ry="8" fill="#c98f3d" />
              <ellipse cx={x - 0.3} cy={y - 0.4} rx="9.4" ry="7.2" fill="#f1c878" />
              <ellipse cx={x - 2.5} cy={y - 2.4} rx="4.3" ry="2.2" fill="#fbe2a6" opacity="0.9" />
              <Ovals at={`${x + 3},${y + 2},30 ${x - 4},${y + 3},-20`} rx={1.5} ry={0.9} fill="#b97f3c" />
            </g>
          ))}
          <Bowl cx={34} cy={31} r={8.6} fill="#8a4a1c">
            <Dots at="31,29 35.5,28 37,32.5 32.5,34 34.5,31" r={1.5} fill="#e7bd72" />
            <path d="M30.5 32.5a3 3 0 0 1 3-2.5" stroke={C.onion} strokeWidth="0.9" fill="none" />
            {coriander("36,35 30,31.5")}
          </Bowl>
        </>
      );
    case "panipuri":
      return (
        <>
          {Array.from({ length: 6 }, (_, i) => {
            const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
            const x = +(24 + Math.cos(a) * 12).toFixed(2);
            const y = +(24 + Math.sin(a) * 12).toFixed(2);
            return (
              <g key={i}>
                <circle cx={x} cy={y + 0.7} r="5" fill="#000" opacity="0.18" />
                <circle cx={x} cy={y} r="5" fill={C.goldDark} />
                <circle cx={x - 0.2} cy={y - 0.3} r="4.4" fill="#efb352" />
                <path
                  d={`M${x - 3.2} ${y - 1.2}a3.6 3.6 0 0 1 3.8-2.3`}
                  stroke="#fbd689"
                  strokeWidth="0.9"
                  strokeLinecap="round"
                  fill="none"
                />
                <circle cx={x + 0.3} cy={y + 0.4} r="2.1" fill="#6b3a10" />
                <circle cx={x + 0.3} cy={y + 0.4} r="1.6" fill="#4c9a48" />
              </g>
            );
          })}
          <Bowl r={5.6} rim={C.steel} rimDark={C.steelDark} fill="#3f8f45">
            <Ovals at="23,23,30 25.5,25,-40" rx={1.6} ry={0.8} fill={C.leafLight} />
            <Dots at="25.5,22.5 22.5,26" r={0.6} fill={C.haldi} />
          </Bowl>
        </>
      );
    case "bhel":
      return (
        <>
          <Mound fill="#f7ebc4" shade="#d9c58c" r={13} />
          <path
            d="M15 20l4 2M20 15l3 4M27 15l-1 5M31 20l-4 2M33 26l-5-1M29 32l-3-4M22 33l1-5M15 28l5-2M18 24l4 1M26 24l4 2M23 20l2 3M21 29l3-2"
            stroke={C.haldi}
            strokeWidth="1"
            strokeLinecap="round"
          />
          <Cubes at="19,19,20 29,24,40 23,30,10" size={2.5} fill={C.tomato} />
          <Cubes at="27,18,30 17,26,60 30,30,15" size={2.1} fill={C.onion} />
          {coriander("23,23 24.5,24 20,31 31,21 26,28")}
          <Dots at="16,32" r={3.2} fill="#c98f3d" />
          <Dots at="16,32" r={2.5} fill="#e7b565" />
          <Dots at="15,31 17.5,33" r={0.5} fill="#9a6a26" />
        </>
      );
    case "sprouts":
      return (
        <Bowl rim={C.cream} rimDark={C.rim} fill="#dfe6b8">
          {pts("18,19 26,17 31,23 29,30 21,31 16,26 24,24").map(([x, y]) => (
            <g key={`${x},${y}`}>
              <path
                d={`M${x + 1.3} ${y}q2.2-.5 2.8 1.8`}
                stroke="#fff8dc"
                strokeWidth="0.8"
                strokeLinecap="round"
                fill="none"
              />
              <circle cx={x} cy={y} r="1.7" fill="#9bbf5e" stroke="#6e9440" strokeWidth="0.4" />
            </g>
          ))}
          <Cubes at="22,20,20 28,26,40 19,28,10" size={2.5} fill={C.tomato} />
          <Cubes at="30,19,30 24,31,60" size={2.1} fill={C.onion} />
          {coriander("21,24 27,21 26,29")}
          {lemonWedge(33, 30, 140)}
        </Bowl>
      );
    case "vadapav":
    case "dabeli": {
      const dabeli = art === "dabeli";
      return (
        <>
          <ellipse cx="24" cy="36.5" rx="14" ry="2.2" fill="#000" opacity="0.16" />
          <rect x="10.5" y="28.5" width="27" height="7.5" rx="3.6" fill={C.bunDark} />
          <rect x="10.5" y="28" width="27" height="7" rx="3.5" fill={C.bun} />
          {dabeli ? (
            <>
              <rect x="9.5" y="23" width="29" height="6.5" rx="3.2" fill="#7a3a1c" />
              <Dots at="12,26 16,27.5 20,26 24,27.5 28,26 32,27.5 36,26" r={1.1} fill="#d8344a" />
              <path
                d="M11 24l2 1.5M15 24l2 1.5M19 24l2 1.5M23 24l2 1.5M27 24l2 1.5M31 24l2 1.5M35 24l2 1.5"
                stroke={C.haldi}
                strokeWidth="0.9"
                strokeLinecap="round"
              />
            </>
          ) : (
            <>
              <path d="M10 26.5h28" stroke={C.tomato} strokeWidth="2.2" strokeLinecap="round" />
              <ellipse cx="24" cy="24.5" rx="13.2" ry="4.8" fill="#a8721c" />
              <ellipse cx="24" cy="24" rx="13.2" ry="4.6" fill="#d79a32" />
              <Dots at="15,24 20,25.5 26,24.5 31,25.5 34,23.5" r={0.7} fill="#9a6a1c" />
            </>
          )}
          <path
            d="M10 22.5c0-8.5 6.5-12 14-12s14 3.5 14 12c0 1-.8 1.5-1.8 1.5H11.8c-1 0-1.8-.5-1.8-1.5z"
            fill={C.bunDark}
          />
          <path
            d="M10.5 22c0-8 6.3-11.2 13.5-11.2S37.5 14 37.5 22c0 .8-.6 1.2-1.5 1.2H12c-.9 0-1.5-.4-1.5-1.2z"
            fill={C.bun}
          />
          <path
            d="M14.5 17.5c2-3.5 6-4.8 10-4.6"
            stroke="#f3cf93"
            strokeWidth="1.5"
            strokeLinecap="round"
            fill="none"
          />
          {dabeli ? (
            <Dots at="34,39 37.5,38 31,40.5" r={1.1} fill="#d8344a" />
          ) : (
            <path d="M30 40.5c4 .8 8-1 9.5-4.5" stroke={C.leaf} strokeWidth="2.4" strokeLinecap="round" fill="none" />
          )}
        </>
      );
    }
    case "pavbhaji":
      return (
        <>
          {pts("33,14,15 36,26,-12").map(([x, y, rot = 0]) => (
            <g key={`${x},${y}`} transform={`rotate(${rot} ${x} ${y})`}>
              <rect x={x - 5.2} y={y - 4.5} width="10.4" height="10.4" rx="3.4" fill={C.bunDark} />
              <rect x={x - 5.2} y={y - 5.2} width="10.4" height="10.4" rx="3.4" fill={C.bun} />
              <rect x={x - 3.6} y={y - 3.8} width="5" height="2.2" rx="1.1" fill="#f3cf93" />
            </g>
          ))}
          <Bowl cx={19.5} cy={24} r={11} fill="#d6502a">
            <Dots at="15,21 24,20 22,29 16,28 25,26" r={1.2} fill="#b83a1c" />
            <Cubes at="19.5,23.5,15" size={4.2} fill="#ffe27a" stroke="#e8c33e" />
            {coriander("23,23 15,25 21,29 18,19")}
          </Bowl>
          {lemonWedge(30, 38, 160)}
          <Cubes at="36,36,20 39,33,50" size={2.2} fill={C.onion} />
        </>
      );
    case "roll":
      return (
        <g transform="rotate(-36 24 24)">
          <rect x="6" y="18.8" width="36" height="12" rx="6" fill="#000" opacity="0.18" />
          <rect x="14" y="18" width="28" height="12" rx="6" fill="#c98f3d" />
          <rect x="14" y="18.4" width="27.5" height="11.2" rx="5.6" fill="#edbf6f" />
          <Ovals at="26,21,20 33,26,-30 30,22,60" rx={1.8} ry={1.1} fill="#a4672a" />
          <ellipse cx="40.6" cy="24" rx="2.4" ry="5.2" fill={C.meat} />
          <Dots at="40.6,22 40.9,25.5" r={0.9} fill={C.herb} />
          <Dots at="40.3,24" r={0.8} fill={C.onion} />
          <path d="M6 20a2 2 0 0 1 2-2h17l2 12H8a2 2 0 0 1-2-2z" fill={C.cream} stroke={C.rim} strokeWidth="0.5" />
          <path d="M10 18v12M15 18v12M20 18v12" stroke="#dd3f93" strokeWidth="1.1" opacity="0.75" />
        </g>
      );
    case "noodles":
      return (
        <>
          <Bowl rim={C.china} rimDark="#8f231c" fill="#e3b565">
            <path
              d="M14 24c2-6 8-6 10-1s8 5 10-1M15 28c3-5 7-4 9 0s6 4 9-1M16 20c3-4 6-3 8 0s6 3 8 0M18 32c2-3 5-3 7-1s5 1 6-1"
              stroke="#f8e2a8"
              strokeWidth="1.5"
              strokeLinecap="round"
              fill="none"
            />
            <path
              d="M15 23c2-3 5-3 7 0M26 29c2-2 4-2 6 0"
              stroke="#c9963f"
              strokeWidth="0.8"
              strokeLinecap="round"
              fill="none"
            />
            <Ovals at="20,19,30 29,27,-40" rx={2.3} ry={0.8} fill="#f0843a" />
            <Ovals at="27,20,60 19,29,-20 24,25,10" rx={2.1} ry={0.8} fill={C.herb} />
            <Dots at="31,23 17,25" r={0.9} fill={C.china} />
          </Bowl>
          <path d="M27 5.5l14.5 18M30.5 4.5l14 17" stroke="#3b2413" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M27 5.5l3 3.7M30.5 4.5l2.8 3.4" stroke={C.china} strokeWidth="1.5" strokeLinecap="round" />
        </>
      );
    case "friedrice": {
      const hot = variant === "schezwan";
      return (
        <Bowl rim={C.china} rimDark="#8f231c" fill={hot ? "#b5571f" : "#cfa85a"}>
          <Mound r={11.5} fill={hot ? "#e08a45" : "#f6e3ae"} shade={hot ? "#b5621f" : "#d9bf7f"} />
          <Ovals
            at="19,19,30 27,17,-40 31,25,70 22,30,10 25,23,-20 17,26,50 29,30,-60"
            rx={1.2}
            ry={0.5}
            fill={hot ? "#fbd9b0" : "#fffaf0"}
          />
          <Dots at="21,22 29,21 24,29 18,28" r={1.1} fill={C.herb} />
          <Cubes at="26,26,20 20,17,40 31,29,10" size={2.3} fill="#f0843a" />
          {hot ? (
            <path
              d="M22 25c1.5 1 3 1 4.5 0M27 19c1.2.8 2.4.8 3.6 0"
              stroke={C.chilli}
              strokeWidth="1.4"
              strokeLinecap="round"
              fill="none"
            />
          ) : (
            <Ovals at="23,25,20 28,23,-30 20,25,60" rx={1.9} ry={1.3} fill="#ffd95e" />
          )}
        </Bowl>
      );
    }
    case "wok":
      return (
        <>
          <rect x="1.5" y="22" width="6" height="4" rx="2" fill={C.wok} />
          <rect x="40.5" y="22" width="6" height="4" rx="2" fill={C.wok} />
          <Bowl r={16} rim="#4a4456" rimDark={C.wok} fill="#6b2f12">
            <path
              d="M13 22a11.5 11.5 0 0 1 9-8.5"
              stroke="#a8562a"
              strokeWidth="1.3"
              strokeLinecap="round"
              fill="none"
              opacity="0.8"
            />
            {WOK[variant ?? "manchurian"] ?? WOK.manchurian}
            <Dots at="20,25 27,23 26,31 32,22 16,23" r={0.9} fill={C.leafLight} />
          </Bowl>
        </>
      );
    case "fish":
      return (
        <>
          <g transform="rotate(-18 24 24)">
            <path
              d="M6.5 25.3c5.5-9 19-10 26.5-2.5l7.5-5-1 7 1.5 7-8-4.5c-7.5 7-21 6-26.5-2z"
              fill="#000"
              opacity="0.2"
            />
            <path d="M6.5 24.3c5.5-9 19-10 26.5-2.5l7.5-5-1 7 1.5 7-8-4.5c-7.5 7-21 6-26.5-2z" fill="#a8611a" />
            <path d="M7.5 24.2c5.3-8 17.5-8.8 24.8-1.8-7.3 6.6-19.5 6-24.8 1.8z" fill="#dd8f2e" />
            <path d="M12 21.5c4-3 10-3.5 15-1" stroke="#f3bd62" strokeWidth="1.3" strokeLinecap="round" fill="none" />
            <path
              d="M16 19.5l1.5 8M21 19l1.5 9M26 19.5l1.5 8"
              stroke="#8f4d12"
              strokeWidth="0.9"
              strokeLinecap="round"
            />
            <circle cx="11" cy="23.5" r="1.1" fill="#2a1b08" />
            <Dots at="18.5,23 23.5,24.5 28.5,23" r={0.6} fill={C.chilli} />
          </g>
          {lemonWedge(13, 37.5, 200)}
          <circle cx="34.5" cy="36" r="3.6" fill="none" stroke={C.onion} strokeWidth="1.4" />
          <circle cx="37.5" cy="33.5" r="2.6" fill="none" stroke="#f3d3e4" strokeWidth="1.2" />
        </>
      );
    case "crab":
      return (
        <>
          <ellipse cx="24" cy="25" rx="17" ry="15" fill="#b8431f" opacity="0.92" />
          <ellipse cx="22" cy="23" rx="11" ry="8" fill="#d2602c" opacity="0.6" />
          <path
            d="M14 26l-5.5 3M14.5 29l-4.5 5M34 26l5.5 3M33.5 29l4.5 5M15 23l-6-1M33 23l6-1"
            stroke="#a82a1a"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <path
            d="M16 19c-3-2-4.5-5-3.5-8M32 19c3-2 4.5-5 3.5-8"
            stroke="#c93a26"
            strokeWidth="2.3"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M9.5 12.5a3.6 3.6 0 1 1 5.5-3l-3 1.5 2.5 2.2a3.6 3.6 0 0 1-5-.7zM38.5 12.5a3.6 3.6 0 1 0-5.5-3l3 1.5-2.5 2.2a3.6 3.6 0 0 0 5-.7z"
            fill="#e0492f"
            stroke="#a82a1a"
            strokeWidth="0.5"
          />
          <ellipse cx="24" cy="25.8" rx="9.6" ry="7.4" fill="#a82a1a" />
          <ellipse cx="24" cy="25" rx="9.6" ry="7.2" fill="#e9553a" />
          <path d="M17.5 23c2-3 8-4 12-1.5" stroke="#ff9478" strokeWidth="1.3" strokeLinecap="round" fill="none" />
          <Dots at="21,19 27,19" r={1.3} fill="#2a1b08" />
          <Dots at="20.7,18.7 26.7,18.7" r={0.4} fill="#fff" />
          {curryLeaf("33,37,-30 13,37,40")}
        </>
      );
    case "prawn":
      return (
        <Bowl fill="#e3922c">
          <path
            d="M14 22a11 11 0 0 1 10-8"
            stroke="#f6c56b"
            strokeWidth="1.3"
            strokeLinecap="round"
            fill="none"
            opacity="0.9"
          />
          {pts("19,21,0 29.5,27,150").map(([x, y, rot = 0]) => (
            <g key={`${x},${y}`} transform={`rotate(${rot} ${x} ${y})`}>
              <path
                d={`M${x + 4} ${y - 2.5}a4.6 4.6 0 1 0 .5 6.2`}
                stroke="#d9603c"
                strokeWidth="4.2"
                strokeLinecap="round"
                fill="none"
              />
              <path
                d={`M${x + 4} ${y - 2.5}a4.6 4.6 0 1 0 .5 6.2`}
                stroke={C.pink}
                strokeWidth="3.2"
                strokeLinecap="round"
                fill="none"
              />
              <path
                d={`M${x - 3.6} ${y - 2.2}l2.2 1M${x - 4.8} ${y + 0.6}h2.4M${x - 3.6} ${y + 3.2}l2-1.2`}
                stroke="#d9603c"
                strokeWidth="0.7"
                strokeLinecap="round"
              />
              <path d={`M${x + 4.3} ${y + 3.5}l2.8-.3-1.3 2.6z`} fill="#e9553a" />
            </g>
          ))}
          {curryLeaf("28,18,30 18,30,-40")}
          <Dots at="31,21 16,26 25,32" r={0.6} fill="#2a1b08" />
        </Bowl>
      );
    case "salad":
      return (
        <Bowl rim={C.cream} rimDark={C.rim} fill="#3f9b5b">
          <Dots at="18,19 28,17 32,25 28,31 19,31 15,25" r={5.2} fill="#56b06a" />
          <Dots at="22,22 28,25 21,28" r={4.6} fill="#86cf8f" />
          <Dots at="17,18 30,30" r={2.6} fill={C.tomato} />
          <Dots at="17,18 30,30" r={1.5} fill="#f58a6c" />
          <Dots at="31,19 17,29" r={2.5} fill="#bfe3a4" />
          <Dots at="31,19 17,29" r={1.5} fill="#e3f4cf" />
          {variant === "paneer" ? (
            <>
              <Cubes at="22,21,15 27,26,-20 21,29,35" size={4.6} fill={C.malai} stroke="#d9a04e" />
              <path
                d="M20.5 20.5l3 1M25.5 25.5l3 1M19.5 28.5l3 1"
                stroke="#7a4a22"
                strokeWidth="0.8"
                strokeLinecap="round"
              />
            </>
          ) : (
            <>
              <Dots at="21,21 23,22.5 22,24.5 24.5,23.5 25,26 23,27 26.5,24 20.5,26 24,20.5" r={0.9} fill="#f3e2b4" />
              <Dots at="27,21 25,29" r={1.4} fill="#f6d94e" />
            </>
          )}
          <circle cx="27.5" cy="20" r="2.3" fill="none" stroke="#b05fa0" strokeWidth="0.9" />
        </Bowl>
      );
    case "grainbowl":
      return (
        <Bowl rim={C.cream} rimDark={C.rim} fill="#f6efd9">
          <path d="M24 11a13 13 0 0 1 12.5 9.5L24 24z" fill="#56b06a" />
          <path d="M36.5 20.5A13 13 0 0 1 30 35.5L24 24z" fill="#f2c230" />
          <Dots at="31,24 33,27.5 29.5,28 30.5,31.5 33.5,23.5" r={0.9} fill="#fbe38a" />
          <Dots at="27,15 31,18 28,19.5" r={1.6} fill="#86cf8f" />
          <Dots at="19,33" r={2.5} fill={C.tomato} />
          <Dots at="19,33" r={1.4} fill="#f58a6c" />
          <g transform="rotate(-25 19 22)">
            {[16.5, 20.5, 24.5].map((y) => (
              <g key={y}>
                <rect
                  x="11.5"
                  y={y}
                  width="14"
                  height="3.3"
                  rx="1.65"
                  fill="#c98a45"
                  stroke="#9a6226"
                  strokeWidth="0.4"
                />
                <path
                  d={`M14.5 ${y + 0.4}l1.5 2.5M18 ${y + 0.4}l1.5 2.5M21.5 ${y + 0.4}l1.5 2.5`}
                  stroke="#5e3410"
                  strokeWidth="0.7"
                  strokeLinecap="round"
                />
              </g>
            ))}
          </g>
        </Bowl>
      );
    case "jamun":
      return (
        <Bowl fill="#e2a23c">
          <path d="M14 22a11 11 0 0 1 9-8" stroke="#f9d58a" strokeWidth="1.3" strokeLinecap="round" fill="none" />
          {pts("18.5,20 29.5,21 23.5,29.5").map(([x, y]) => (
            <g key={`${x},${y}`}>
              <circle cx={x} cy={y + 0.8} r="5.3" fill="#000" opacity="0.22" />
              <circle cx={x} cy={y} r="5.3" fill="#4a200c" />
              <circle cx={x - 0.3} cy={y - 0.4} r="4.7" fill="#7c3a16" />
              <ellipse cx={x - 1.7} cy={y - 2} rx="1.8" ry="1.1" fill="#c07a44" opacity="0.9" />
            </g>
          ))}
          <Dots at="24,20.5 30,27 18,27.5" r={0.8} fill="#8fcf6a" />
        </Bowl>
      );
    case "rasmalai":
      return (
        <Bowl fill="#fbe7a6">
          {pts("18.5,20 29.5,21.5 23,29.5").map(([x, y]) => (
            <g key={`${x},${y}`}>
              <ellipse cx={x} cy={y + 0.7} rx="5.4" ry="4.9" fill="#d9bd6a" />
              <ellipse cx={x} cy={y} rx="5.4" ry="4.9" fill="#fff7e0" />
              <ellipse cx={x - 1.5} cy={y - 1.6} rx="2.1" ry="1.2" fill="#fff" />
            </g>
          ))}
          <Dots at="19,19.5 30,22 23.5,29 25,23.5 16,26" r={0.8} fill="#7cc35c" />
          <path
            d="M21 22l1.5 1M28 20.5l1.5-1M22 31l1.5-.8M31 27.5l1.2 1"
            stroke="#e56a05"
            strokeWidth="0.7"
            strokeLinecap="round"
          />
        </Bowl>
      );
    case "custard":
      return (
        <Bowl rim="#eef4fa" rimDark="#b7c5d4" fill="#f7d962">
          <path d="M15 22a10 10 0 0 1 9-7.5" stroke="#fdeea6" strokeWidth="1.5" strokeLinecap="round" fill="none" />
          <Dots at="19,20 28,27" r={2.6} fill="#fff3c9" />
          <Dots at="18.3,19.5 19.7,20.6 27.3,26.5 28.7,27.6" r={0.4} fill="#8a6a2a" />
          <Dots at="27,18 31,23 17,27 22,31" r={1.5} fill="#c8324a" />
          <Dots at="23,24 30,30" r={2} fill="#8ac45a" />
          <Dots at="21,16 15,23" r={1.8} fill="#7a4a9a" />
          <path d="M24 28.5c1.5-3 5-3 5.5 0z" fill="#f0563a" />
        </Bowl>
      );
    case "brownie":
      return (
        <>
          <g transform="rotate(8 22 25)">
            <rect x="10.5" y="14.8" width="23" height="21" rx="2.8" fill="#000" opacity="0.2" />
            <rect x="10.5" y="14" width="23" height="21" rx="2.8" fill="#2f190d" />
            <rect x="11.5" y="14.5" width="21" height="18" rx="2.2" fill="#5a321b" />
            <path
              d="M13.5 19c3-2 6 2 9 0s5-2 8 0M13.5 25c3-2 6 2 9 0s5-2 8 0"
              stroke="#7a4a2c"
              strokeWidth="0.9"
              strokeLinecap="round"
              fill="none"
            />
            <Ovals at="16,22,20 26,21,-30 21,28,50 28,28,10" rx={1.6} ry={1} fill="#d2ac72" />
            <path
              d="M12 16.5l19 15M17 15l14 11"
              stroke="#22110a"
              strokeWidth="0.8"
              strokeLinecap="round"
              opacity="0.7"
            />
          </g>
          <circle cx="34.5" cy="16.3" r="6" fill="#000" opacity="0.16" />
          <circle cx="34.5" cy="15.5" r="6" fill="#ecdcb0" />
          <circle cx="34.2" cy="15.1" r="5.3" fill="#fff8e3" />
          <path d="M31.5 13.5a3.6 3.6 0 0 1 3.5-2" stroke="#fff" strokeWidth="1.1" strokeLinecap="round" fill="none" />
          <path d="M31 17.5c2 2.5 5 2.5 7 .5" stroke="#3a1d0f" strokeWidth="1.3" strokeLinecap="round" fill="none" />
        </>
      );
    case "chikki":
      return (
        <>
          {pts("21,20,-16 28,31,12").map(([x, y, rot = 0], i) => (
            <g key={`${x},${y}`} transform={`rotate(${rot} ${x} ${y})`}>
              <rect
                x={x - (i ? 9 : 12)}
                y={y - 5.2}
                width={i ? 18 : 24}
                height="12"
                rx="1.8"
                fill="#000"
                opacity="0.2"
              />
              <rect x={x - (i ? 9 : 12)} y={y - 6} width={i ? 18 : 24} height="12" rx="1.8" fill="#9a5f17" />
              <rect
                x={x - (i ? 8.4 : 11.4)}
                y={y - 5.6}
                width={i ? 16.8 : 22.8}
                height="10.4"
                rx="1.4"
                fill="#cf8a2c"
              />
              <Ovals
                at={(i
                  ? "-5,-2,20 0,2,-30 5,-1,60 -3,2.5,80"
                  : "-8,-2,20 -3,2,-30 2,-2,60 7,1.5,10 -6,2.5,80 6,-2.5,-40"
                )
                  .split(" ")
                  .map((p) => {
                    const [dx, dy, r] = p.split(",").map(Number) as [number, number, number];
                    return `${x + dx},${y + dy},${r}`;
                  })
                  .join(" ")}
                rx={2.1}
                ry={1.4}
                fill="#f0d49a"
                stroke="#c9a05a"
              />
            </g>
          ))}
        </>
      );
    case "thali":
      return (
        <>
          <Mound cx={24} cy={28} r={7.5} fill="#fdf8ea" shade="#e3d9bd" />
          <Bowl cx={12.5} cy={18} r={5.2} rim={C.steel} rimDark={C.steelDark} fill={C.haldi} />
          <Bowl cx={24} cy={11.5} r={5.2} rim={C.steel} rimDark={C.steelDark} fill="#56b06a" />
          <Bowl cx={35.5} cy={18} r={5.2} rim={C.steel} rimDark={C.steelDark} fill={C.makhani} />
          <circle cx="37" cy="33" r="5.4" fill="#c98f3d" />
          <circle cx="37" cy="32.6" r="4.8" fill="#f1c878" />
          <Dots at="35.5,31.5 38.5,33.5 36.5,34.5 38.5,30.5" r={0.5} fill="#b97f3c" />
          <Dots at="11,33" r={2} fill={C.tomato} />
          <Dots at="24,28" r={1.4} fill="#ffe27a" />
        </>
      );
    case "cloche":
    default:
      return (
        <>
          <ellipse cx="24" cy="34.5" rx="16" ry="2.6" fill="#000" opacity="0.16" />
          <rect x="7.5" y="31" width="33" height="3.4" rx="1.7" fill={C.steelDark} />
          <path d="M10.5 31a13.5 13.5 0 0 1 27 0z" fill={C.steel} />
          <path
            d="M14.5 27a9.5 9.5 0 0 1 7.5-8"
            stroke="#fff"
            strokeWidth="1.5"
            strokeLinecap="round"
            fill="none"
            opacity="0.9"
          />
          <circle cx="24" cy="15.5" r="2.3" fill={C.steelDark} />
        </>
      );
  }
}

function Base({ base }: { base: Plating["base"] }) {
  if (base === "leaf") {
    return (
      <>
        <circle cx="24" cy="24" r="23.5" fill="#1c5c36" />
        <circle cx="24" cy="24" r="22.6" fill="#2f8f55" />
        <path d="M4.5 33.5L43.5 14.5" stroke="#9bd9a8" strokeWidth="1.1" strokeLinecap="round" opacity="0.75" />
        <path
          d="M11 30.5l-3.5-9M17 27.5l-4-12M23 24.5L19.5 9M29 21.5L26.5 6M35 18.5l-1.5-8M13 29.5l5 10M19 26.5l6.5 15M25 23.5l7 15M31 20.5l7.5 12M37 17.5l5 6"
          stroke="#1f6b3d"
          strokeWidth="0.7"
          strokeLinecap="round"
          opacity="0.55"
        />
      </>
    );
  }
  return (
    <>
      <circle cx="24" cy="24" r="23.5" fill="#cdb98a" />
      <circle cx="24" cy="24" r="22.8" fill="#fdf6e3" />
      <circle cx="24" cy="24" r="17.5" fill="#f4e8c9" />
      <circle cx="24" cy="24" r="17.5" fill="none" stroke="#e0cfa2" strokeWidth="0.7" />
      <path
        d="M6 20a18.5 18.5 0 0 1 13-13.5"
        stroke="#fff"
        strokeWidth="1.3"
        strokeLinecap="round"
        fill="none"
        opacity="0.8"
      />
    </>
  );
}

/**
 * A dish on its plate. Give it a dish name (and, if known, the kitchen's
 * cuisine as a fallback), or a ready-made plating. Decorative by default: the
 * dish's name is always written next to it.
 */
export function Plate({
  dish,
  cuisine,
  plating,
  className = "size-10",
  title,
  dim = false,
}: {
  dish?: string;
  cuisine?: string;
  plating?: Plating;
  className?: string;
  /** Read out by screen readers. Leave out where the name is written beside the plate. */
  title?: string;
  /** For a dish that cannot be ordered: drawn in grey. */
  dim?: boolean;
}) {
  const what = plating ?? (dish ? platingFor(dish, cuisine) : (platingForCuisine(cuisine) ?? platingFor("")));
  return (
    <svg
      viewBox="0 0 48 48"
      className={`shrink-0 drop-shadow-[0_3px_5px_rgb(0_0_0/0.45)] ${dim ? "opacity-45 grayscale" : ""} ${className}`}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <Base base={what.base} />
      {draw(what)}
    </svg>
  );
}

/** The cart with nothing in it: a plate with its bowls waiting, and a spoon beside it. */
export function EmptyThali({ className = "size-24" }: { className?: string }) {
  return (
    <svg viewBox="0 0 56 48" className={`drop-shadow-[0_6px_10px_rgb(0_0_0/0.5)] ${className}`} aria-hidden>
      <g opacity="0.92">
        <Base base="plate" />
        <Bowl cx={15} cy={18.5} r={6} rim={C.steel} rimDark={C.steelDark} fill="#eef1f4" />
        <Bowl cx={33} cy={18.5} r={6} rim={C.steel} rimDark={C.steelDark} fill="#eef1f4" />
        <Bowl cx={24} cy={32.5} r={6.6} rim={C.steel} rimDark={C.steelDark} fill="#eef1f4" />
      </g>
      <path
        d="M51.5 8c-2.2 0-3.5 2.8-3.5 6.5 0 2.8 1 4.8 2.5 5.6L50 40a1.5 1.5 0 0 0 3 0l-.5-19.9c1.5-.8 2.5-2.8 2.5-5.6 0-3.7-1.3-6.5-3.5-6.5z"
        fill={C.steel}
        stroke={C.steelDark}
        strokeWidth="0.5"
      />
    </svg>
  );
}

/** What an order was made of, as a little overlapping row of plates. */
export function PlateStack({ dishes, className = "size-8" }: { dishes: readonly string[]; className?: string }) {
  const unique = [...new Set(dishes)];
  const shown = unique.slice(0, 4);
  return (
    <span className="flex shrink-0 items-center" aria-hidden>
      {shown.map((dish, i) => (
        <Plate key={dish} dish={dish} className={`${className} ${i > 0 ? "-ml-2.5" : ""}`} />
      ))}
      {unique.length > shown.length && (
        <span className="-ml-1.5 text-[11px] font-semibold text-smoke-400">+{unique.length - shown.length}</span>
      )}
    </span>
  );
}

export type { FoodArt };
