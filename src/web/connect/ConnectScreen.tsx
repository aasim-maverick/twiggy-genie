"use client";

import { KeyRound, PlugZap, Unplug } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api, messageOf } from "@/web/lib/api";
import { clientGuides } from "@/web/lib/connect";
import { ago } from "@/web/lib/format";
import type { ConnectionView } from "@/web/lib/types";
import { useSession } from "@/web/session";
import { Button, Ornament, Spinner } from "@/web/ui/kit";
import { useToast } from "@/web/ui/toast";
import { CopyButton, Powers, Shell } from "./shared";

/**
 * /connect: how to bring your own assistant, and which ones you have let in.
 */
export function ConnectScreen() {
  // The site's own address, known only in the browser.
  const origin = useSyncExternalStore(
    () => () => undefined,
    () => window.location.origin,
    () => "",
  );
  const mcpUrl = `${origin}/mcp`;
  const guides = clientGuides(mcpUrl);
  const [chosen, setChosen] = useState(guides[0]!.id);
  const guide = guides.find((g) => g.id === chosen) ?? guides[0]!;

  return (
    <Shell>
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 py-10">
        <header className="text-center">
          <p className="text-xs font-semibold tracking-[0.24em] text-smoke-500 uppercase">Twiggy speaks MCP</p>
          <h1 className="mt-2 font-display text-5xl leading-tight text-brass-shine sm:text-6xl">
            Bring your own assistant
          </h1>
          <p className="mx-auto mt-3 max-w-xl text-smoke-300">
            Give Claude, ChatGPT, Cursor or any MCP client one address. It sends you here to sign in and approve, and
            from then on it can order for you, under the same rules as Genie. There is no token to copy.
          </p>
        </header>

        <section aria-label="The address" className="panel rounded-3xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <PlugZap className="size-6 shrink-0 text-brass-300" aria-hidden />
            <div className="min-w-56 flex-1">
              <p className="text-[11px] font-semibold tracking-[0.18em] text-smoke-500 uppercase">
                The one address to paste
              </p>
              <code className="block font-mono text-base break-all text-smoke-50">{mcpUrl}</code>
            </div>
            <CopyButton text={mcpUrl} label="Copy address" />
          </div>
          <ol className="mt-5 grid gap-3 text-sm sm:grid-cols-3">
            {[
              ["Paste", "Add the address to your assistant as an MCP server or connector."],
              ["Approve", "It opens Twiggy. Sign in, read what it may do, tap Allow."],
              ["Order", "Ask it for food. It shows you the bill; nothing is placed without your yes."],
            ].map(([title, body], i) => (
              <li key={title} className="rounded-2xl border border-white/8 bg-night-950/40 p-4">
                <span className="font-display text-2xl text-saffron-400">{i + 1}</span>
                <p className="mt-1 font-semibold text-smoke-50">{title}</p>
                <p className="mt-1 text-smoke-400">{body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="guides-title" className="panel rounded-3xl p-5 sm:p-6">
          <h2 id="guides-title" className="font-display text-2xl text-brass-300">
            Where are you connecting from?
          </h2>
          <div role="tablist" aria-label="Assistant" className="mt-4 flex flex-wrap gap-2">
            {guides.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={g.id === guide.id}
                onClick={() => setChosen(g.id)}
                className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-sm font-medium transition ${
                  g.id === guide.id
                    ? "border-saffron-400 bg-saffron-400/15 text-saffron-300"
                    : "border-white/10 text-smoke-300 hover:border-brass-400/60 hover:text-smoke-50"
                }`}
              >
                {g.name}
              </button>
            ))}
          </div>
          <div role="tabpanel" className="mt-5">
            <ol className="flex flex-col gap-2 text-sm text-smoke-200">
              {guide.steps.map((step, i) => (
                <li key={step} className="flex gap-3">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brass-400/15 text-[11px] font-bold text-brass-300">
                    {i + 1}
                  </span>
                  {step}
                </li>
              ))}
            </ol>
            {guide.snippet && (
              <div className="mt-4 rounded-2xl bg-night-950/70 p-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] font-semibold tracking-[0.18em] text-smoke-500 uppercase">
                    {guide.snippet.label}
                  </span>
                  <CopyButton text={guide.snippet.text} />
                </div>
                <pre className="mt-2 overflow-x-auto font-mono text-xs leading-relaxed text-smoke-200">
                  {guide.snippet.text}
                </pre>
              </div>
            )}
          </div>
          <p className="mt-5 flex items-start gap-2 border-t border-white/6 pt-4 text-sm text-smoke-400">
            <KeyRound className="mt-0.5 size-4 shrink-0 text-brass-300" aria-hidden />
            <span>
              A client that cannot sign in this way can use a personal access token instead:{" "}
              <Link href="/profile#tokens" className="font-semibold text-brass-300 hover:underline">
                create one in your profile
              </Link>{" "}
              and send it as a bearer token.
            </span>
          </p>
        </section>

        <section aria-label="What an assistant can do">
          <Powers app="A connected assistant" />
        </section>

        <Ornament />
        <ConnectedApps />
      </main>
    </Shell>
  );
}

function ConnectedApps() {
  const { status } = useSession();
  const toast = useToast();
  const [apps, setApps] = useState<ConnectionView[] | null>(null);
  const [ending, setEnding] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .connections()
      .then((r) => setApps(r.connections))
      .catch(() => setApps([]));
  }, []);
  useEffect(() => {
    if (status === "signed-in") load();
  }, [status, load]);

  async function disconnect(app: ConnectionView) {
    setEnding(app.id);
    try {
      await api.disconnect(app.id);
      toast.show("ok", `${app.app_name} disconnected`, "Its access ended this instant.");
      load();
    } catch (err) {
      toast.show("error", "Could not disconnect", messageOf(err));
    } finally {
      setEnding(null);
    }
  }

  return (
    <section id="apps" aria-labelledby="apps-title" className="panel scroll-mt-6 rounded-3xl p-5 sm:p-6">
      <h2 id="apps-title" className="font-display text-2xl text-brass-300">
        Connected apps
      </h2>
      <p className="mt-1 text-sm text-smoke-400">
        Assistants you have allowed to order for you. You can end any of them here.
      </p>

      <div className="mt-4">
        {status === "loading" || (status === "signed-in" && apps === null) ? (
          <Spinner label="Looking for connected apps" />
        ) : status !== "signed-in" ? (
          <p className="text-sm text-smoke-300">
            <Link href="/login?next=/connect" className="font-semibold text-brass-300 hover:underline">
              Log in
            </Link>{" "}
            to see the apps connected to your account.
          </p>
        ) : apps!.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-white/10 p-5 text-center text-sm text-smoke-400">
            No assistant is connected yet. Paste the address above into one and it will show up here.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {apps!.map((app) => (
              <li
                key={app.id}
                className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/8 bg-night-950/40 px-4 py-3"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brass-400/12 text-brass-300">
                  <PlugZap className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-smoke-50">{app.app_name}</p>
                  <p className="truncate text-xs text-smoke-400">
                    <span className="font-mono text-smoke-300">{app.returns_to}</span> · connected{" "}
                    {ago(app.connected_at)}
                    {app.last_used_at ? ` · last used ${ago(app.last_used_at)}` : ""}
                  </p>
                </div>
                <Button variant="danger" size="sm" busy={ending === app.id} onClick={() => void disconnect(app)}>
                  <Unplug className="size-3.5" aria-hidden />
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
