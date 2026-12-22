"use client";

import { LogOut, Menu, MessageSquarePlus, ShoppingBag, Trash2, UserRound, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, api } from "../lib/api";
import { ago, newChatId } from "../lib/format";
import type { ConversationSummary, GenieMessage, PublicUser } from "../lib/types";
import { useSession } from "../session";
import { LampLoader, Wordmark } from "../ui/kit";
import { ChatView, type ChatHandle } from "./ChatView";
import { Tray } from "./Tray";
import { TwiggyProvider, useTwiggy } from "./twiggy";

/**
 * The Genie screen: conversations on the left, the chat in the middle, the
 * cart and the live order on the right. On a phone the two sides become
 * drawers.
 */

export function GenieApp() {
  const router = useRouter();
  const { status, user } = useSession();

  useEffect(() => {
    if (status === "anonymous") router.replace("/login?next=/genie");
  }, [status, router]);

  if (status !== "signed-in" || !user) return <LampLoader />;
  return (
    <TwiggyProvider>
      <Workspace user={user} />
    </TwiggyProvider>
  );
}

/* --------------------------------- sidebar -------------------------------- */

function Sidebar({
  user,
  chats,
  activeId,
  onOpen,
  onNew,
  onDelete,
}: {
  user: PublicUser;
  chats: ConversationSummary[] | null;
  activeId: string;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
}) {
  const router = useRouter();
  const { logout } = useSession();
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4">
      <Wordmark compact />
      <button
        type="button"
        onClick={onNew}
        className="flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-brass-500/50 text-sm font-semibold text-brass-300 transition hover:bg-brass-400/10"
      >
        <MessageSquarePlus className="size-4" aria-hidden />
        New wish
      </button>

      <nav aria-label="Past conversations" className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2">
        <p className="px-2 pb-1.5 text-[10px] font-semibold tracking-[0.2em] text-smoke-600 uppercase">
          Earlier wishes
        </p>
        {chats === null ? (
          <div className="flex flex-col gap-2 px-2">
            <div className="skeleton h-9" />
            <div className="skeleton h-9" />
          </div>
        ) : chats.length === 0 ? (
          <p className="px-2 text-sm text-smoke-500">Nothing yet. Your conversations will appear here.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {chats.map((chat) => {
              const active = chat.id === activeId;
              return (
                <li key={chat.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => onOpen(chat.id)}
                    aria-current={active ? "page" : undefined}
                    className={`flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 pr-9 text-left transition ${
                      active ? "bg-brass-400/12 text-smoke-50" : "text-smoke-300 hover:bg-white/5"
                    }`}
                  >
                    <span className="truncate text-sm">{chat.title}</span>
                    <span className="text-[11px] text-smoke-600">{ago(chat.updated_at)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(chat.id)}
                    aria-label={`Delete conversation: ${chat.title}`}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 cursor-pointer rounded-md p-1.5 text-smoke-600 opacity-0 transition group-hover:opacity-100 hover:bg-white/8 hover:text-chilli-400 focus-visible:opacity-100"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      <div className="flex items-center gap-2 border-t border-white/6 pt-3">
        <Link
          href="/profile"
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1.5 transition hover:bg-white/5"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brass-400/15 text-brass-300">
            <UserRound className="size-4.5" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-smoke-50">{user.name || "Guest"}</span>
            <span className="block truncate text-[11px] text-smoke-500">
              {user.email ?? "Guest pass"} · Profile and access tokens
            </span>
          </span>
        </Link>
        <button
          type="button"
          onClick={async () => {
            await logout();
            router.push("/");
          }}
          aria-label="Log out"
          title="Log out"
          className="cursor-pointer rounded-lg p-2 text-smoke-500 hover:bg-white/5 hover:text-smoke-100"
        >
          <LogOut className="size-4" />
        </button>
      </div>
    </div>
  );
}

/* --------------------------------- drawers -------------------------------- */

function Drawer({
  open,
  onClose,
  side,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  side: "left" | "right";
  label: string;
  children: ReactNode;
}) {
  return (
    <div className={`fixed inset-0 z-50 ${open ? "" : "pointer-events-none"}`} aria-hidden={!open}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close"
        onClick={onClose}
        className={`absolute inset-0 bg-night-950/70 backdrop-blur-sm transition-opacity ${open ? "opacity-100" : "opacity-0"}`}
      />
      <div
        role="dialog"
        aria-label={label}
        inert={!open}
        className={`absolute inset-y-0 flex w-[min(24rem,calc(100%-2.5rem))] flex-col bg-night-900 shadow-2xl transition-transform duration-300 ${
          side === "left" ? "left-0 border-r" : "right-0 border-l"
        } border-brass-500/20 ${open ? "translate-x-0" : side === "left" ? "-translate-x-full" : "translate-x-full"}`}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className={`absolute top-3 z-10 cursor-pointer rounded-lg p-2 text-smoke-400 hover:bg-white/8 hover:text-smoke-50 ${
            side === "left" ? "right-2" : "left-2"
          }`}
        >
          <X className="size-5" />
        </button>
        <div className={`min-h-0 flex-1 ${side === "right" ? "pt-10" : ""}`}>{children}</div>
      </div>
    </div>
  );
}

/* -------------------------------- workspace -------------------------------- */

type Loaded = { id: string; messages: GenieMessage[] };

function Workspace({ user }: { user: PublicUser }) {
  const params = useSearchParams();
  const { cart } = useTwiggy();

  // The conversation shown. A new one gets its id up front; it only exists on the server once a message is sent.
  const [activeId, setActiveId] = useState(() => params.get("c") ?? newChatId());
  const [loaded, setLoaded] = useState<Loaded | null>(() => (params.get("c") ? null : { id: activeId, messages: [] }));
  const [chats, setChats] = useState<ConversationSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState<"history" | "cart" | null>(null);
  const handle = useRef<ChatHandle | null>(null);

  const refreshChats = useCallback(() => {
    api
      .chats()
      .then(setChats)
      .catch(() => setChats((c) => c ?? []));
  }, []);
  useEffect(refreshChats, [refreshChats]);

  // Load the stored messages of a conversation opened from the URL or the sidebar.
  useEffect(() => {
    if (loaded?.id === activeId) return;
    let cancelled = false;
    api
      .chat(activeId)
      .then((chat) => !cancelled && setLoaded({ id: activeId, messages: chat.messages }))
      .catch((err) => {
        if (cancelled) return;
        // An id nobody has used yet (or someone else's): start it as a new conversation.
        if (err instanceof ApiError && err.status !== 404 && err.status !== 400) console.error(err);
        setLoaded({ id: activeId, messages: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, loaded]);

  const show = useCallback((id: string, messages: GenieMessage[] | null) => {
    setActiveId(id);
    setLoaded(messages ? { id, messages } : null);
    setDrawer(null);
    window.history.pushState(null, "", messages ? "/genie" : `/genie?c=${encodeURIComponent(id)}`);
  }, []);

  const startNew = useCallback(() => show(newChatId(), []), [show]);

  const onTurnDone = useCallback(() => {
    // After the first message the conversation exists on the server, so it can have an address.
    if (!new URLSearchParams(window.location.search).has("c")) {
      window.history.replaceState(null, "", `/genie?c=${encodeURIComponent(activeId)}`);
    }
    refreshChats();
  }, [activeId, refreshChats]);

  const remove = useCallback(
    async (id: string) => {
      setChats((all) => all?.filter((c) => c.id !== id) ?? null);
      await api.deleteChat(id).catch(() => undefined);
      if (id === activeId) startNew();
    },
    [activeId, startNew],
  );

  const askGenie = useCallback((text: string) => {
    setDrawer(null);
    handle.current?.send(text);
  }, []);

  const sidebar = (
    <Sidebar
      user={user}
      chats={chats}
      activeId={activeId}
      onOpen={(id) => id !== activeId && show(id, null)}
      onNew={startNew}
      onDelete={remove}
    />
  );
  const tray = <Tray genieBusy={busy} onAskGenie={askGenie} />;
  const count = cart?.item_count ?? 0;

  return (
    <div className="flex h-dvh min-h-0 w-full">
      <aside className="hidden w-72 shrink-0 border-r border-white/6 bg-night-950/40 xl:block">{sidebar}</aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-white/6 px-3 py-2 xl:hidden">
          <button
            type="button"
            onClick={() => setDrawer("history")}
            aria-label="Conversations and profile"
            className="cursor-pointer rounded-lg p-2 text-smoke-300 hover:bg-white/8"
          >
            <Menu className="size-5" />
          </button>
          <Wordmark compact href="/genie" />
          <button
            type="button"
            onClick={() => setDrawer("cart")}
            aria-label={`Your cart, ${count} items`}
            className="relative cursor-pointer rounded-lg p-2 text-smoke-300 hover:bg-white/8 lg:invisible"
          >
            <ShoppingBag className="size-5" />
            {count > 0 && (
              <span className="absolute -top-0.5 -right-0.5 grid size-4.5 place-items-center rounded-full bg-saffron-500 text-[10px] font-bold text-night-950">
                {count}
              </span>
            )}
          </button>
        </header>

        {loaded && loaded.id === activeId ? (
          <ChatView
            key={loaded.id}
            id={loaded.id}
            initialMessages={loaded.messages}
            user={user}
            handleRef={handle}
            onBusyChange={setBusy}
            onTurnDone={onTurnDone}
          />
        ) : (
          <LampLoader label="Unrolling the scroll…" />
        )}
      </main>

      <aside className="hidden w-[23.5rem] shrink-0 border-l border-white/6 bg-night-950/40 lg:block">{tray}</aside>

      <div className="xl:hidden">
        <Drawer open={drawer === "history"} onClose={() => setDrawer(null)} side="left" label="Conversations">
          {sidebar}
        </Drawer>
      </div>
      <div className="lg:hidden">
        <Drawer open={drawer === "cart"} onClose={() => setDrawer(null)} side="right" label="Your cart">
          {tray}
        </Drawer>
      </div>
    </div>
  );
}
