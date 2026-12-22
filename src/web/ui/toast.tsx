"use client";

import { CircleAlert, CircleCheck, ShieldAlert, X } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

type Tone = "ok" | "error" | "blocked";
interface Toast {
  id: number;
  tone: Tone;
  title: string;
  detail?: string;
}

interface ToastValue {
  show: (tone: Tone, title: string, detail?: string) => void;
}

const ToastContext = createContext<ToastValue | null>(null);

const ICON = { ok: CircleCheck, error: CircleAlert, blocked: ShieldAlert } as const;
const TONE = {
  ok: "border-mint-500/40 text-mint-400",
  error: "border-chilli-500/40 text-chilli-400",
  blocked: "border-saffron-500/50 text-saffron-400",
} as const;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const show = useCallback<ToastValue["show"]>(
    (tone, title, detail) => {
      const id = nextId.current++;
      setToasts((all) => [...all.slice(-2), { id, tone, title, detail }]);
      setTimeout(() => dismiss(id), tone === "ok" ? 3200 : 6500);
    },
    [dismiss],
  );
  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-4 z-[80] flex flex-col items-center gap-2 px-4"
      >
        {toasts.map((t) => {
          const Icon = ICON[t.tone];
          return (
            <div
              key={t.id}
              role="status"
              className={`panel animate-rise pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-2xl border px-4 py-3 ${TONE[t.tone]}`}
            >
              <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-smoke-50">{t.title}</p>
                {t.detail && <p className="mt-0.5 text-sm text-smoke-300">{t.detail}</p>}
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="rounded-md p-1 text-smoke-400 hover:text-smoke-50"
                aria-label="Dismiss"
              >
                <X className="size-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside <ToastProvider>");
  return value;
}
