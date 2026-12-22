/**
 * The night sky behind every screen: a fixed field of stars, a few of which
 * twinkle. Positions are a fixed list, not random, so the server and the
 * browser draw the same sky and nothing shifts when the page wakes up.
 */
const STARS: Array<[x: number, y: number, size: number, delay: number]> = [
  [4, 8, 1.5, 0],
  [11, 22, 1, 1.2],
  [17, 5, 2, 2.1],
  [23, 31, 1, 0.4],
  [29, 12, 1.5, 3.0],
  [36, 44, 1, 1.7],
  [41, 7, 1, 2.6],
  [47, 19, 2, 0.9],
  [53, 36, 1, 3.4],
  [58, 4, 1.5, 1.1],
  [63, 26, 1, 2.2],
  [69, 13, 2, 0.2],
  [74, 41, 1, 1.9],
  [79, 8, 1, 3.1],
  [84, 29, 1.5, 0.7],
  [89, 16, 1, 2.8],
  [94, 38, 2, 1.4],
  [97, 6, 1, 0.5],
  [8, 52, 1, 2.4],
  [21, 63, 1.5, 0.8],
  [33, 71, 1, 3.3],
  [45, 58, 1, 1.6],
  [56, 77, 1.5, 0.3],
  [67, 62, 1, 2.9],
  [78, 73, 1, 1.0],
  [88, 57, 1.5, 2.0],
  [95, 81, 1, 3.6],
  [14, 86, 1, 1.3],
  [39, 92, 1.5, 2.5],
  [61, 90, 1, 0.6],
];

export function Sky() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      {STARS.map(([x, y, size, delay]) => (
        <span
          key={`${x}-${y}`}
          className="animate-twinkle absolute rounded-full bg-brass-200"
          style={{
            left: `${x}%`,
            top: `${y}%`,
            width: size,
            height: size,
            animationDelay: `${delay}s`,
            boxShadow: size > 1.5 ? "0 0 6px 1px rgb(251 230 180 / 0.5)" : undefined,
          }}
        />
      ))}
    </div>
  );
}
