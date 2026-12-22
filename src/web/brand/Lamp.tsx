import { useId } from "react";

/**
 * The lamp. Drawn by hand as SVG so it scales from a 20px avatar to the hero,
 * and so its flame and smoke can move.
 *
 * `smoke` adds rising wisps; `busy` makes them livelier (Genie is working).
 */
export function Lamp({
  className = "",
  smoke = false,
  busy = false,
  title,
}: {
  className?: string;
  smoke?: boolean;
  busy?: boolean;
  title?: string;
}) {
  const id = useId();
  const brass = `brass-${id}`;
  const flame = `flame-${id}`;
  const glow = `glow-${id}`;
  return (
    <svg
      viewBox="0 0 220 190"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <linearGradient id={brass} x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0" stopColor="#fff1c9" />
          <stop offset="0.3" stopColor="#f5d285" />
          <stop offset="0.7" stopColor="#d2982c" />
          <stop offset="1" stopColor="#7a5212" />
        </linearGradient>
        <radialGradient id={flame} cx="0.5" cy="0.75" r="0.7">
          <stop offset="0" stopColor="#fff7d6" />
          <stop offset="0.45" stopColor="#ffb347" />
          <stop offset="1" stopColor="#ff6a00" />
        </radialGradient>
        <radialGradient id={glow} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffb347" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ffb347" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* smoke rising from the spout */}
      {smoke && (
        <g fill="none" stroke="#c3b9e6" strokeLinecap="round" strokeWidth="3.5">
          {[
            "M191 74 C 176 58, 206 46, 190 30 C 178 18, 198 10, 192 0",
            "M187 76 C 168 62, 190 50, 174 36 C 162 26, 176 14, 170 4",
            "M195 76 C 212 60, 194 50, 208 36 C 218 26, 204 16, 210 6",
          ].map((d, i) => (
            <path
              key={d}
              d={d}
              strokeDasharray="60 180"
              className="animate-wisp"
              style={{ animationDelay: `${i * 1.3}s`, animationDuration: busy ? "2.2s" : "5s", opacity: 0 }}
            />
          ))}
        </g>
      )}

      {/* glow and flame at the tip of the spout */}
      <circle cx="192" cy="78" r="30" fill={`url(#${glow})`} />
      <g className="animate-flicker" style={{ transformOrigin: "192px 92px" }}>
        <path d="M192 94 C 179 84, 190 76, 191 62 C 203 74, 205 86, 192 94 Z" fill={`url(#${flame})`} />
      </g>

      {/* handle */}
      <path
        d="M52 118 C 20 116, 12 80, 38 78 C 54 77, 58 92, 50 100"
        fill="none"
        stroke={`url(#${brass})`}
        strokeWidth="8"
        strokeLinecap="round"
      />
      {/* body and spout */}
      <path
        d="M44 112 C 50 146, 128 156, 152 126 C 164 112, 178 104, 200 96 C 184 94, 164 98, 148 108 C 120 98, 76 98, 44 112 Z"
        fill={`url(#${brass})`}
      />
      {/* a band of light along the belly */}
      <path
        d="M58 122 C 78 138, 118 140, 140 124"
        fill="none"
        stroke="#fff1c9"
        strokeOpacity="0.55"
        strokeWidth="3"
        strokeLinecap="round"
      />
      {/* lid and knob */}
      <path d="M76 103 C 82 82, 118 82, 124 103 Z" fill={`url(#${brass})`} />
      <circle cx="100" cy="80" r="6" fill={`url(#${brass})`} />
      {/* foot */}
      <path d="M86 146 L 114 146 L 122 164 L 78 164 Z" fill={`url(#${brass})`} />
      <ellipse cx="100" cy="166" rx="34" ry="7" fill={`url(#${brass})`} />
      {/* a small jewel */}
      <circle cx="100" cy="118" r="5" fill="#dd3f93" stroke="#fff1c9" strokeWidth="1.5" />
    </svg>
  );
}
