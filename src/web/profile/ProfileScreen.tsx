"use client";

import { ArrowLeft, BookHeart, Check, Copy, History, KeyRound, LogOut, PlugZap, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import {
  AddressFields,
  AllergenPicker,
  BudgetField,
  DietPicker,
  draftFromUser,
  draftProblem,
  draftToInput,
  type ProfileDraft,
} from "../auth/profile-fields";
import { api, messageOf } from "../lib/api";
import { ago, rupees, statusLabel } from "../lib/format";
import type { NoteView, OrderView, PreferencesView, PublicToken, PublicUser } from "../lib/types";
import { useSession } from "../session";
import { Button, Field, Input, LampLoader, Ornament, Select, Spinner, Wordmark } from "../ui/kit";
import { useToast } from "../ui/toast";

/** Profile, what Genie remembers, access tokens for MCP clients, and past orders. */

export function ProfileScreen() {
  const router = useRouter();
  const { status, user } = useSession();
  useEffect(() => {
    if (status === "anonymous") router.replace("/login?next=/profile");
  }, [status, router]);
  if (status !== "signed-in" || !user) return <LampLoader />;
  return <Profile user={user} />;
}

function Section({ title, lead, children, id }: { title: string; lead?: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="panel flex scroll-mt-6 flex-col gap-5 rounded-3xl p-5 sm:p-7">
      <header>
        <h2 className="font-display text-2xl text-brass-300">{title}</h2>
        {lead && <p className="mt-1 text-sm text-smoke-400">{lead}</p>}
      </header>
      {children}
    </section>
  );
}

function Profile({ user }: { user: PublicUser }) {
  const router = useRouter();
  const { setUser, logout } = useSession();
  const toast = useToast();
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFromUser(user));
  const [saving, setSaving] = useState(false);
  const patch = (p: Partial<ProfileDraft>) => setDraft((d) => ({ ...d, ...p }));

  const problem = draftProblem(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftFromUser(user));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (problem) return;
    setSaving(true);
    try {
      const updated = await api.updateProfile(draftToInput(draft));
      setUser(updated);
      setDraft(draftFromUser(updated));
      toast.show("ok", "Profile saved", "Genie uses it from your next message.");
    } catch (err) {
      toast.show("error", "Could not save", messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-8">
      <header className="flex items-center justify-between gap-4">
        <Wordmark compact href="/genie" />
        <div className="flex items-center gap-1">
          <Link
            href="/genie"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-smoke-300 hover:bg-white/5 hover:text-smoke-50"
          >
            <ArrowLeft className="size-4" aria-hidden />
            Back to Genie
          </Link>
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              await logout();
              router.push("/");
            }}
          >
            <LogOut className="size-4" aria-hidden />
            Log out
          </Button>
        </div>
      </header>

      <div>
        <h1 className="font-display text-4xl text-brass-shine">{user.name || "Your profile"}</h1>
        <p className="mt-1 text-smoke-400">
          {user.email ?? "Guest pass: this profile lives for 30 days and has no password."}
        </p>
      </div>

      <form onSubmit={save} className="contents">
        <Section
          title="What you eat"
          lead="Twiggy enforces these on every cart and order, whichever assistant is ordering for you."
        >
          <Field label="Name">
            {(props) => (
              <Input {...props} maxLength={80} value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
            )}
          </Field>
          <DietPicker value={draft.diet} onChange={(diet) => patch({ diet })} />
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-smoke-300">Allergens to keep out of your cart</p>
            <AllergenPicker value={draft.allergens} onChange={(allergens) => patch({ allergens })} />
            {user.allergen_notes.length > 0 && (
              <p className="text-xs text-saffron-300">
                You also mentioned {user.allergen_notes.join(", ")}. Twiggy has no label for that, so it cannot be
                checked: please read the dish details yourself.
              </p>
            )}
          </div>
        </Section>

        <Section title="Where and how much" lead="Orders always go to this address. No assistant can change it.">
          <AddressFields draft={draft} onChange={patch} />
          <BudgetField value={draft.budget} onChange={(budget) => patch({ budget })} />
        </Section>

        <div className="sticky bottom-4 z-10 flex items-center justify-between gap-4 rounded-2xl border border-brass-500/25 bg-night-900/95 px-4 py-3 shadow-2xl backdrop-blur">
          <p className="text-sm text-smoke-400">{problem ?? (dirty ? "You have unsaved changes." : "All saved.")}</p>
          <Button type="submit" busy={saving} disabled={!dirty || problem !== null}>
            Save profile
          </Button>
        </div>
      </form>

      <Memory />
      <Tokens />
      <Orders />
    </main>
  );
}

/* --------------------------------- memory --------------------------------- */

const NOTE_LABEL: Record<NoteView["kind"], string> = { like: "Likes", dislike: "Avoids", note: "Note" };
const NOTE_TONE: Record<NoteView["kind"], string> = {
  like: "bg-mint-400/15 text-mint-400",
  dislike: "bg-chilli-500/15 text-chilli-400",
  note: "bg-brass-400/15 text-brass-300",
};

/**
 * Everything Genie remembers, in one place, with a way to remove each note.
 * Habits are worked out from the orders below every time; only the notes are stored.
 */
function Memory() {
  const toast = useToast();
  const [prefs, setPrefs] = useState<PreferencesView | null>(null);
  const [text, setText] = useState("");
  const [kind, setKind] = useState<NoteView["kind"]>("like");
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    () =>
      api
        .preferences()
        .then(setPrefs)
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setSaving(true);
    try {
      await api.rememberNote(text.trim(), kind);
      setText("");
      await load();
    } catch (err) {
      toast.show("error", "Not saved", messageOf(err));
    } finally {
      setSaving(false);
    }
  };
  const forget = async (note: NoteView) => {
    try {
      await api.forgetNote(note.id);
      await load();
    } catch (err) {
      toast.show("error", "Could not forget that", messageOf(err));
    }
  };

  const basket = prefs?.usual ?? prefs?.last_order ?? null;
  return (
    <Section
      id="memory"
      title="What Genie remembers"
      lead="Habits are worked out from your past orders each time, never stored. Notes are things you told Genie; delete any of them here. Neither can change your diet or allergies: those are set above and enforced on every order."
    >
      {prefs === null ? (
        <Spinner />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-white/8 bg-night-900/50 p-4">
              <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
                <History className="size-3.5" aria-hidden />
                {prefs.usual ? "Your usual" : "Last order"}
              </p>
              {basket ? (
                <>
                  <p className="mt-1 font-display text-lg text-brass-300">{basket.restaurant.name}</p>
                  <p className="text-sm text-smoke-300">
                    {basket.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}
                  </p>
                  <p className="mt-1 text-xs text-smoke-500">
                    {prefs.usual ? `Ordered ${basket.times_ordered} times, last ` : "Ordered "}
                    {ago(basket.last_ordered_at)} · was {rupees(basket.total_then)}
                  </p>
                  {basket.problems.length > 0 && (
                    <p className="mt-2 text-xs text-chilli-400">Today: {basket.problems.join(" ")}</p>
                  )}
                </>
              ) : (
                <p className="mt-1 text-sm text-smoke-500">Nothing yet. Order something and it will show up here.</p>
              )}
            </div>
            <div className="rounded-2xl border border-white/8 bg-night-900/50 p-4">
              <p className="text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
                Habits from {prefs.orders_counted} {prefs.orders_counted === 1 ? "order" : "orders"}
              </p>
              {prefs.orders_counted === 0 ? (
                <p className="mt-1 text-sm text-smoke-500">No pattern to see yet.</p>
              ) : (
                <dl className="mt-1 flex flex-col gap-1 text-sm">
                  {prefs.favourite_dishes.length > 0 && (
                    <div>
                      <dt className="inline text-smoke-500">Often: </dt>
                      <dd className="inline text-smoke-100">
                        {prefs.favourite_dishes
                          .slice(0, 3)
                          .map((d) => `${d.name} (${d.times_ordered}×)`)
                          .join(", ")}
                      </dd>
                    </div>
                  )}
                  {prefs.favourite_restaurants.length > 0 && (
                    <div>
                      <dt className="inline text-smoke-500">From: </dt>
                      <dd className="inline text-smoke-100">
                        {prefs.favourite_restaurants.map((r) => r.name).join(", ")}
                      </dd>
                    </div>
                  )}
                  <div className="text-smoke-300">
                    {[
                      prefs.typical_spend !== null ? `spends about ${rupees(prefs.typical_spend)}` : "",
                      prefs.typical_spice !== null ? `spice ${prefs.typical_spice} of 5` : "",
                      prefs.usual_meal ? `mostly ${prefs.usual_meal}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "More orders will sharpen this."}
                  </div>
                </dl>
              )}
            </div>
          </div>

          <div>
            <p className="flex items-center gap-2 text-sm font-semibold text-smoke-50">
              <BookHeart className="size-4 text-rani-400" aria-hidden />
              Things you told Genie
            </p>
            {prefs.notes.length === 0 ? (
              <p className="mt-2 text-sm text-smoke-500">
                Nothing yet. Tell Genie in the chat (“remember I like it extra spicy”) or add a note below.
              </p>
            ) : (
              <ul className="mt-2 flex flex-col gap-2">
                {prefs.notes.map((note) => (
                  <li
                    key={note.id}
                    className="flex items-center gap-3 rounded-xl border border-white/8 bg-night-900/50 px-3 py-2"
                  >
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${NOTE_TONE[note.kind]}`}>
                      {NOTE_LABEL[note.kind]}
                    </span>
                    <span className="min-w-0 flex-1 text-sm text-smoke-100">{note.text}</span>
                    <span className="hidden shrink-0 text-xs text-smoke-600 sm:inline">{ago(note.created_at)}</span>
                    <button
                      type="button"
                      onClick={() => void forget(note)}
                      aria-label={`Forget: ${note.text}`}
                      className="shrink-0 cursor-pointer rounded-lg p-1.5 text-smoke-500 hover:bg-chilli-500/15 hover:text-chilli-400"
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={add} className="mt-3 flex flex-wrap items-end gap-2">
              <div className="w-32">
                <Field label="Kind">
                  {(field) => (
                    <Select {...field} value={kind} onChange={(e) => setKind(e.target.value as NoteView["kind"])}>
                      <option value="like">Likes</option>
                      <option value="dislike">Avoids</option>
                      <option value="note">Note</option>
                    </Select>
                  )}
                </Field>
              </div>
              <div className="min-w-48 flex-1">
                <Field label="A taste to remember">
                  {(field) => (
                    <Input
                      {...field}
                      value={text}
                      maxLength={140}
                      onChange={(e) => setText(e.target.value)}
                      placeholder="extra spicy, no paneer, filter coffee with breakfast…"
                    />
                  )}
                </Field>
              </div>
              <Button type="submit" variant="brass" busy={saving} disabled={text.trim().length < 2}>
                Remember
              </Button>
            </form>
          </div>
        </>
      )}
    </Section>
  );
}

/* ------------------------------ access tokens ----------------------------- */

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="brass"
      size="sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text).catch(() => undefined);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }}
    >
      {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {copied ? "Copied" : label}
    </Button>
  );
}

function Tokens() {
  const toast = useToast();
  const [tokens, setTokens] = useState<PublicToken[] | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<{ token: string; name: string } | null>(null);
  // The site's own address, known only in the browser.
  const origin = useSyncExternalStore(
    () => () => undefined,
    () => window.location.origin,
    () => "",
  );

  const load = useCallback(() => {
    api
      .tokens()
      .then(setTokens)
      .catch(() => setTokens([]));
  }, []);
  useEffect(load, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const made = await api.createToken(name.trim());
      setFresh({ token: made.token, name: made.details.name ?? "token" });
      setName("");
      load();
    } catch (err) {
      toast.show("error", "Could not create a token", messageOf(err));
    } finally {
      setCreating(false);
    }
  }

  const mcpUrl = `${origin}/mcp`;
  const config = fresh
    ? JSON.stringify(
        { mcpServers: { twiggy: { url: mcpUrl, headers: { Authorization: `Bearer ${fresh.token}` } } } },
        null,
        2,
      )
    : "";

  return (
    <Section
      id="tokens"
      title="Connect another assistant"
      lead="Twiggy speaks MCP. Most assistants connect with one address and a sign-in, no token needed. For the ones that cannot, create a token here."
    >
      <Link
        href="/connect"
        className="flex items-center justify-between gap-3 rounded-2xl border border-brass-500/30 bg-brass-400/6 px-4 py-3 text-sm text-smoke-200 hover:border-brass-400/70"
      >
        <span>
          <strong className="text-brass-300">Connect with one address</strong> and see the apps you have connected
        </span>
        <span aria-hidden className="text-brass-300">
          →
        </span>
      </Link>
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/8 bg-night-950/50 px-4 py-3">
        <PlugZap className="size-5 shrink-0 text-brass-300" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold tracking-[0.18em] text-smoke-500 uppercase">MCP server URL</p>
          <code className="block truncate font-mono text-sm text-smoke-50">{mcpUrl}</code>
        </div>
        <CopyButton text={mcpUrl} />
      </div>

      <form onSubmit={create} className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <Field label="New access token" hint="Name it after where you will use it.">
            {(props) => (
              <Input
                {...props}
                maxLength={60}
                placeholder="Claude Desktop"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
        </div>
        <Button type="submit" busy={creating} className="mb-[1.35rem]">
          <KeyRound className="size-4" aria-hidden />
          Create token
        </Button>
      </form>

      {fresh && (
        <div className="animate-rise flex flex-col gap-3 rounded-2xl border border-mint-500/40 bg-mint-500/8 p-4">
          <p className="text-sm font-semibold text-smoke-50">
            Copy this token now. It is shown once; Twiggy stores only a fingerprint of it.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <code className="min-w-0 flex-1 rounded-lg bg-night-950/70 px-3 py-2 font-mono text-xs break-all text-mint-400">
              {fresh.token}
            </code>
            <CopyButton text={fresh.token} />
          </div>
          <details className="text-sm text-smoke-300">
            <summary className="cursor-pointer font-medium text-brass-300">
              Config for Cursor and other MCP clients
            </summary>
            <pre className="mt-2 overflow-x-auto rounded-lg bg-night-950/70 p-3 font-mono text-xs text-smoke-300">
              {config}
            </pre>
            <div className="mt-2">
              <CopyButton text={config} label="Copy config" />
            </div>
          </details>
          <button
            type="button"
            onClick={() => setFresh(null)}
            className="cursor-pointer self-start text-xs text-smoke-500 hover:text-smoke-100"
          >
            I have saved it
          </button>
        </div>
      )}

      {tokens === null ? (
        <Spinner />
      ) : tokens.length === 0 ? (
        <p className="text-sm text-smoke-500">No tokens yet.</p>
      ) : (
        <ul className="divide-y divide-white/6 rounded-2xl border border-white/8">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-4 py-3">
              <KeyRound className="size-4 shrink-0 text-smoke-500" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-smoke-50">{t.name ?? "Unnamed token"}</p>
                <p className="font-mono text-xs text-smoke-500">
                  ····{t.hint} · made {ago(t.created_at)} ·{" "}
                  {t.last_used_at ? `used ${ago(t.last_used_at)}` : "never used"}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Revoke ${t.name ?? "token"}`}
                onClick={async () => {
                  await api.revokeToken(t.id).catch((err) => toast.show("error", "Could not revoke", messageOf(err)));
                  load();
                }}
              >
                <Trash2 className="size-3.5" aria-hidden />
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/* ------------------------------- past orders ------------------------------ */

const STATUS_TONE: Record<string, string> = {
  DELIVERED: "bg-mint-500/15 text-mint-400",
  CANCELLED: "bg-chilli-500/15 text-chilli-400",
};

function Orders() {
  const router = useRouter();
  const toast = useToast();
  const [again, setAgain] = useState<string | null>(null);
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  // Refills the cart through the same checks as any add, then goes to the chat, where the cart panel shows it.
  const orderAgain = async (order: OrderView) => {
    setAgain(order.order_id);
    try {
      const result = await api.reorder({ order_id: order.order_id });
      toast.show(
        result.skipped.length ? "blocked" : "ok",
        `Cart refilled from ${order.restaurant.name}`,
        result.skipped.length
          ? `Left out: ${result.skipped.map((s) => s.name).join(", ")}.`
          : "Nothing is ordered until you check out.",
      );
      router.push("/genie");
    } catch (err) {
      toast.show("error", "Could not refill the cart", messageOf(err));
    } finally {
      setAgain(null);
    }
  };
  useEffect(() => {
    api
      .orders(10)
      .then(setOrders)
      .catch(() => setOrders([]));
  }, []);

  return (
    <Section title="Past orders" lead="Your ten most recent.">
      {orders === null ? (
        <Spinner />
      ) : orders.length === 0 ? (
        <p className="text-sm text-smoke-500">Nothing ordered yet. Genie is waiting.</p>
      ) : (
        <ul className="flex flex-col">
          {orders.map((o, i) => (
            <li key={o.order_id}>
              {i > 0 && <Ornament className="py-3" />}
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-semibold text-smoke-50">{o.restaurant.name}</p>
                  <p className="text-sm text-smoke-400">{o.items.map((x) => `${x.quantity} × ${x.name}`).join(", ")}</p>
                  <p className="mt-0.5 font-mono text-xs text-smoke-600">
                    {o.order_id} · {ago(o.placed_at)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-mono font-semibold text-brass-300">{rupees(o.total)}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[o.status] ?? "bg-brass-400/15 text-brass-300"}`}
                  >
                    {statusLabel(o.status)}
                  </span>
                  <Button size="sm" variant="ghost" busy={again === o.order_id} onClick={() => void orderAgain(o)}>
                    <RotateCcw className="size-3.5" aria-hidden />
                    Order again
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
