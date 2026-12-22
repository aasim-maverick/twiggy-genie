/**
 * Button styling as a plain function, in a file of its own so both server and
 * client components can use it (for links that should look like buttons).
 */

export type Variant = "primary" | "brass" | "ghost" | "danger" | "paper";
export type Size = "sm" | "md" | "lg";

const VARIANT: Record<Variant, string> = {
  primary:
    "bg-linear-to-b from-saffron-400 to-saffron-600 text-night-950 shadow-[0_8px_24px_-8px_rgb(255_132_25/0.7)] hover:from-saffron-300 hover:to-saffron-500",
  brass: "border border-brass-500/50 text-brass-300 hover:border-brass-400 hover:bg-brass-400/10",
  ghost: "text-smoke-300 hover:bg-white/5 hover:text-smoke-50",
  danger: "border border-chilli-500/50 text-chilli-400 hover:bg-chilli-500/10",
  paper: "bg-ink-900 text-paper-50 hover:bg-ink-700",
};
const SIZE: Record<Size, string> = {
  sm: "h-8 gap-1.5 rounded-lg px-3 text-sm",
  md: "h-10 gap-2 rounded-xl px-4 text-sm",
  lg: "h-12 gap-2 rounded-2xl px-6 text-base",
};

export const buttonClass = (variant: Variant = "primary", size: Size = "md", extra = "") =>
  `inline-flex shrink-0 cursor-pointer items-center justify-center font-semibold transition active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT[variant]} ${SIZE[size]} ${extra}`;
