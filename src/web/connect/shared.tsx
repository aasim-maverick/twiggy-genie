"use client";

import { Check, Copy, ShieldCheck, ShieldX } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { CAN_DO, CANNOT_DO } from "@/web/lib/connect";
import { Button, Wordmark } from "@/web/ui/kit";

export function Shell({ children, back = true }: { children: ReactNode; back?: boolean }) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4 py-5 sm:px-6">
      <header className="flex items-center justify-between gap-3">
        <Wordmark href="/" />
        {back && (
          <Link href="/genie" className="shrink-0 text-sm whitespace-nowrap text-smoke-400 hover:text-brass-300">
            Open Genie
          </Link>
        )}
      </header>
      {children}
    </div>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="brass"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          /* clipboard blocked: the text is on screen to copy by hand */
        }
      }}
    >
      {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {copied ? "Copied" : label}
    </Button>
  );
}

/** The two lists every consent screen should have: what is being granted, and what is not on the table at all. */
export function Powers({ app }: { app: string }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="rounded-2xl border border-mint-500/25 bg-mint-500/6 p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-mint-400">
          <ShieldCheck className="size-4" aria-hidden />
          {app} will be able to
        </h3>
        <ul className="mt-3 flex flex-col gap-2 text-sm text-smoke-200">
          {CAN_DO.map((line) => (
            <li key={line} className="flex gap-2">
              <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-mint-400" />
              {line}
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded-2xl border border-white/8 bg-night-950/40 p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-smoke-300">
          <ShieldX className="size-4" aria-hidden />
          No assistant can ever
        </h3>
        <ul className="mt-3 flex flex-col gap-2 text-sm text-smoke-400">
          {CANNOT_DO.map((line) => (
            <li key={line} className="flex gap-2">
              <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-smoke-600" />
              {line}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
