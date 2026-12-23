"use client";

import { LoaderCircle, X } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { Lamp } from "../brand/Lamp";
import { buttonClass, type Size, type Variant } from "./button-class";
import type { VegType } from "../lib/types";

/** The small set of building blocks every screen is made of. */

/* ------------------------------- buttons --------------------------------- */

export function Button({
  variant = "primary",
  size = "md",
  busy = false,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      aria-busy={busy || undefined}
      className={buttonClass(variant, size, className)}
    >
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

/* -------------------------------- fields --------------------------------- */

const CONTROL =
  "h-11 w-full rounded-xl border border-night-600 bg-night-900/70 px-3.5 text-[15px] text-smoke-50 placeholder:text-smoke-600 transition focus:border-brass-400 focus:outline-none focus:ring-2 focus:ring-brass-400/25";

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error ?? hint;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-smoke-300">
        {label}
      </label>
      {children({ id, "aria-describedby": note ? noteId : undefined, "aria-invalid": error ? true : undefined })}
      {note && (
        <p id={noteId} className={`text-xs ${error ? "text-chilli-400" : "text-smoke-500"}`}>
          {note}
        </p>
      )}
    </div>
  );
}

/** A small down-arrow for selects, drawn in the smoke colour. */
const CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23a399cd' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`;

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${CONTROL} ${props.className ?? ""}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`${CONTROL} appearance-none bg-[length:1rem] bg-[position:right_0.75rem_center] bg-no-repeat pr-9 ${props.className ?? ""}`}
      style={{ backgroundImage: CHEVRON, ...props.style }}
    />
  );
}

/** A pill that toggles on and off: allergens, quick choices. */
export function TogglePill({
  pressed,
  onChange,
  children,
  tone = "brass",
}: {
  pressed: boolean;
  onChange: (next: boolean) => void;
  children: ReactNode;
  tone?: "brass" | "chilli";
}) {
  const on =
    tone === "chilli"
      ? "border-chilli-400 bg-chilli-500/15 text-chilli-400"
      : "border-brass-400 bg-brass-400/15 text-brass-200";
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onChange(!pressed)}
      className={`h-9 cursor-pointer rounded-full border px-3.5 text-sm font-medium transition ${
        pressed ? on : "border-night-600 text-smoke-400 hover:border-smoke-500 hover:text-smoke-100"
      }`}
    >
      {children}
    </button>
  );
}

/* ------------------------------ food marks ------------------------------- */

const VEG_COLOUR: Record<VegType, string> = { veg: "#2bb67b", egg: "#e0a100", nonveg: "#c0392b" };
const VEG_LABEL: Record<VegType, string> = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" };

/** The square-and-dot mark printed on every food packet in India. */
export function VegMark({ type, className = "" }: { type: VegType; className?: string }) {
  const colour = VEG_COLOUR[type];
  return (
    <span
      role="img"
      aria-label={VEG_LABEL[type]}
      title={VEG_LABEL[type]}
      className={`inline-grid size-3.5 shrink-0 place-items-center rounded-[3px] border-[1.5px] bg-white/90 ${className}`}
      style={{ borderColor: colour }}
    >
      {type === "nonveg" ? (
        <span
          className="block size-0 border-x-[3.5px] border-b-[6px] border-x-transparent"
          style={{ borderBottomColor: colour }}
        />
      ) : (
        <span className="block size-1.5 rounded-full" style={{ background: colour }} />
      )}
    </span>
  );
}

/** Spice level as small red chillies, 0 to 5. */
export function Spice({ level, className = "" }: { level: number; className?: string }) {
  if (level <= 0) return null;
  return (
    <span
      className={`inline-flex items-center ${className}`}
      role="img"
      aria-label={`Spice level ${level} of 5`}
      title={`Spice level ${level} of 5`}
    >
      {Array.from({ length: Math.min(level, 5) }, (_, i) => (
        <svg key={i} viewBox="0 0 12 12" className="-mr-0.5 size-3.5" aria-hidden>
          <path
            d="M7.6 3.3c1.9 1.3 1.7 4.3-.4 6.1-1.5 1.3-3.7 1.7-5.7 1.1 2.1-.5 3.2-1.8 3.7-3.5.4-1.3.5-2.8 1.2-3.6z"
            fill="#ef4444"
          />
          <path d="M6.4 6.4c.2-.9.5-1.7 1-2.2" stroke="#ff9d9d" strokeWidth="0.7" strokeLinecap="round" fill="none" />
          <path
            d="M7.2 3.5c.1-1 .7-1.9 1.7-2.3M6.6 3.3c.6-.4 1.5-.4 2.1.2"
            stroke="#3f9b5b"
            strokeWidth="1.1"
            strokeLinecap="round"
            fill="none"
          />
        </svg>
      ))}
    </span>
  );
}

/* -------------------------------- brand ---------------------------------- */

export function Wordmark({ href = "/", compact = false }: { href?: string; compact?: boolean }) {
  return (
    <Link href={href} className="group inline-flex min-w-0 items-center gap-2.5" aria-label="Twiggy Genie, home">
      <Lamp className={`shrink-0 ${compact ? "h-7 w-8" : "h-9 w-10"}`} />
      <span className="flex flex-col leading-none">
        <span className={`font-display whitespace-nowrap text-brass-shine ${compact ? "text-xl" : "text-2xl"}`}>
          Twiggy Genie
        </span>
        {!compact && (
          <span className="mt-1 text-[10px] font-semibold tracking-[0.28em] text-smoke-500 uppercase">
            Aapka hukum, humari delivery
          </span>
        )}
      </span>
    </Link>
  );
}

/** A thin brass rule with a diamond in the middle. */
export function Ornament({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden className={`flex items-center gap-3 text-brass-500/60 ${className}`}>
      <span className="h-px flex-1 bg-linear-to-r from-transparent to-brass-500/50" />
      <svg viewBox="0 0 40 12" className="h-3 w-10" fill="currentColor">
        <path d="M20 0 L26 6 L20 12 L14 6 Z" />
        <circle cx="6" cy="6" r="2" />
        <circle cx="34" cy="6" r="2" />
      </svg>
      <span className="h-px flex-1 bg-linear-to-l from-transparent to-brass-500/50" />
    </div>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-smoke-400">
      <LoaderCircle className="size-4 animate-spin" aria-hidden />
      {label}
    </span>
  );
}

/** A whole-screen wait, with the lamp. */
export function LampLoader({ label = "Polishing the lamp…" }: { label?: string }) {
  return (
    <div role="status" className="flex flex-1 flex-col items-center justify-center gap-4 p-10">
      <Lamp className="animate-float h-24 w-28" smoke busy />
      <p className="text-sm text-smoke-400">{label}</p>
    </div>
  );
}

/* -------------------------------- dialog --------------------------------- */

export function Dialog({
  open,
  onClose,
  title,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-label={title}
      className={`panel m-auto w-[calc(100%-2rem)] rounded-3xl p-0 text-smoke-100 backdrop:bg-night-950/75 backdrop:backdrop-blur-sm ${
        wide ? "max-w-2xl" : "max-w-md"
      }`}
    >
      {open && (
        <div className="flex max-h-[85dvh] flex-col">
          <header className="flex items-center justify-between gap-4 border-b border-white/5 px-5 py-4">
            <h2 className="font-display text-xl text-brass-300">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg p-1.5 text-smoke-400 hover:bg-white/5 hover:text-smoke-50"
              aria-label="Close"
            >
              <X className="size-5" />
            </button>
          </header>
          <div className="overflow-y-auto p-5">{children}</div>
        </div>
      )}
    </dialog>
  );
}
