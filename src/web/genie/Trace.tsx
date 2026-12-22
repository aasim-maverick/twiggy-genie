"use client";

import { Check, ChevronRight, CircleHelp, LoaderCircle, ShieldAlert, Sparkles, TriangleAlert, Zap } from "lucide-react";
import { useState } from "react";
import { planLabel, type TraceStep } from "../lib/trace";
import type { TurnMetadata } from "../lib/types";

/**
 * "Behind the smoke": what Genie decided and did in a turn.
 *
 * First the decision the SERVER made before the model saw the message (ask,
 * act or confirm, and why). Then every tool call, in order, with its arguments
 * and outcome, including the calls Twiggy refused. Each row opens to show the
 * exact input and output.
 */

const MODE_STYLE = {
  clarify: { icon: CircleHelp, className: "border-rani-400/50 bg-rani-500/12 text-rani-400" },
  act: { icon: Zap, className: "border-brass-400/50 bg-brass-400/12 text-brass-300" },
  confirm: { icon: Check, className: "border-mint-400/50 bg-mint-500/12 text-mint-400" },
} as const;

export function PlanChip({ plan }: { plan: TurnMetadata["plan"] }) {
  const [open, setOpen] = useState(false);
  const { mode, because } = planLabel(plan);
  const style = MODE_STYLE[plan.mode] ?? MODE_STYLE.act;
  const Icon = style.icon;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Decided in code, before the model saw your message"
        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition hover:brightness-125 ${style.className}`}
      >
        <Icon className="size-3.5" aria-hidden />
        {mode}
        <span className="font-normal opacity-80">because {because}</span>
        <ChevronRight className={`size-3.5 opacity-70 transition ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open && (
        <p className="max-w-xl rounded-xl border border-white/8 bg-night-900/70 px-3 py-2 text-xs leading-relaxed text-smoke-300">
          <span className="font-semibold text-smoke-100">Decided in code, not by the model.</span> {plan.reason}{" "}
          <span className="font-mono text-smoke-500">[{plan.code}]</span>
        </p>
      )}
    </div>
  );
}

const STATE_ICON = {
  running: <LoaderCircle className="size-3.5 animate-spin text-brass-300" aria-label="Running" />,
  ok: <Check className="size-3.5 text-mint-400" strokeWidth={3} aria-label="Done" />,
  refused: <ShieldAlert className="size-3.5 text-saffron-400" aria-label="Refused" />,
  failed: <TriangleAlert className="size-3.5 text-chilli-400" aria-label="Failed" />,
} as const;

function StepRow({ step }: { step: TraceStep }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="group">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/4"
      >
        <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-night-800 ring-1 ring-white/8">
          {STATE_ICON[step.state]}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[13px] font-semibold text-smoke-100">{step.title}</span>
            <code className="font-mono text-[11px] text-smoke-500">{step.tool}</code>
            {step.chips.map((chip) => (
              <span key={chip} className="rounded-md bg-white/6 px-1.5 py-0.5 text-[11px] text-smoke-300">
                {chip}
              </span>
            ))}
            {step.code && (
              <span className="rounded-md bg-saffron-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-saffron-400">
                {step.code}
              </span>
            )}
          </span>
          {step.summary && (
            <span
              className={`mt-0.5 block text-xs leading-snug ${step.state === "ok" ? "text-smoke-400" : "text-saffron-300"}`}
            >
              {step.summary}
            </span>
          )}
        </span>
        <ChevronRight
          className={`mt-1 size-3.5 shrink-0 text-smoke-600 transition group-hover:text-smoke-300 ${open ? "rotate-90" : ""}`}
          aria-hidden
        />
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-9 grid gap-2 text-[11px]">
          <Raw label="Input" value={step.input ?? {}} />
          {step.output && (
            <Raw label={step.output.ok ? "Output" : "Refusal"} value={step.output.data ?? step.output.error ?? {}} />
          )}
        </div>
      )}
    </li>
  );
}

function Raw({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="overflow-hidden rounded-lg border border-white/8 bg-night-950/70">
      <p className="border-b border-white/8 px-2.5 py-1 font-semibold tracking-wider text-smoke-500 uppercase">
        {label}
      </p>
      <pre className="max-h-64 overflow-auto p-2.5 font-mono leading-relaxed text-smoke-300">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

export function Trace({ steps }: { steps: TraceStep[] }) {
  if (steps.length === 0) return null;
  return (
    <div className="rounded-2xl border border-white/6 bg-night-900/45 p-1.5">
      <p className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-[10px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
        <Sparkles className="size-3" aria-hidden />
        Behind the smoke
      </p>
      <ol>
        {steps.map((step) => (
          <StepRow key={step.id} step={step} />
        ))}
      </ol>
    </div>
  );
}

/** The small print under a reply: how long it took and what it cost. */
export function TurnFootnote({ meta }: { meta: TurnMetadata }) {
  if (meta.duration_ms === undefined) return null;
  const parts = [
    `${(meta.duration_ms / 1000).toFixed(1)} s`,
    meta.steps ? `${meta.steps} model ${meta.steps === 1 ? "call" : "calls"}` : null,
    meta.usage?.total_tokens ? `${meta.usage.total_tokens.toLocaleString("en-IN")} tokens` : null,
    meta.model,
  ].filter(Boolean);
  return <p className="font-mono text-[10px] text-smoke-600">{parts.join(" · ")}</p>;
}
