"use client";

import { Check, Copy, Crown, Lock, Minus, Plus, Radio, ReceiptText, ShieldAlert, Trash2, Users, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { AllergenPicker, DietPicker } from "../auth/profile-fields";
import { StatusTrack } from "../genie/cards/OrderCards";
import { ApiError, api, messageOf } from "../lib/api";
import { allergenLabel, clock, dietLabel, plural, rupees } from "../lib/format";
import { changesBetween, initials, shareUrl } from "../lib/group";
import type { DishView, GroupInviteView, GroupPreviewView, GroupView, MenuView } from "../lib/types";
import { useSession } from "../session";
import { Plate } from "../brand/Food";
import { Button, Dialog, Field, Input, LampLoader, Ornament, Spice, Spinner, VegMark, Wordmark } from "../ui/kit";
import { useToast } from "../ui/toast";

/**
 * A group order: the page a share link opens.
 *
 * Whoever opens it sees who invited them and to which restaurant, joins with
 * a name and their own diet and allergies (no account needed), and adds dishes
 * to one shared cart. The menu each person sees is judged against their own
 * profile, and so is every dish they add, on the server. Everyone's screen
 * follows the cart live. Only the host can turn it into an order.
 */

export function GroupScreen() {
  const { code } = useParams<{ code: string }>();
  const { status, user } = useSession();
  const [invite, setInvite] = useState<GroupInviteView | "missing" | null>(null);
  const [group, setGroup] = useState<GroupView | null>(null);

  // What the link leads to. Asked again once we know who is looking, so "joined" is right.
  useEffect(() => {
    if (status === "loading") return;
    let cancelled = false;
    api
      .groupInvite(code)
      .then((i) => !cancelled && setInvite(i))
      .catch(() => !cancelled && setInvite("missing"));
    return () => {
      cancelled = true;
    };
  }, [code, status, user?.id]);

  // Someone who has already joined goes straight in.
  const joined = invite !== null && invite !== "missing" && invite.joined;
  useEffect(() => {
    if (!joined) return;
    let cancelled = false;
    api
      .group(code)
      .then((g) => !cancelled && setGroup(g))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [joined, code]);

  if (invite === null || status === "loading" || (joined && !group))
    return <LampLoader label="Finding your friends…" />;
  if (invite === "missing") return <Missing />;
  if (group) return <Room initial={group} />;
  return <Invite invite={invite} onJoined={setGroup} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-4 py-5 sm:px-6">
      <header className="flex items-center justify-between">
        <Wordmark href="/genie" />
        <Link href="/genie" className="text-sm text-smoke-400 hover:text-brass-300">
          Back to Genie
        </Link>
      </header>
      {children}
    </div>
  );
}

function Missing() {
  return (
    <Shell>
      <div className="m-auto max-w-md text-center">
        <h1 className="font-display text-4xl text-brass-shine">This link leads nowhere</h1>
        <p className="mt-3 text-smoke-300">
          There is no group order with that code. Ask whoever sent it to share the link again.
        </p>
      </div>
    </Shell>
  );
}

/* --------------------------------- joining -------------------------------- */

function Invite({ invite, onJoined }: { invite: GroupInviteView; onJoined: (group: GroupView) => void }) {
  const { user, setUser } = useSession();
  const toast = useToast();
  const [name, setName] = useState("");
  const [diet, setDiet] = useState("");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const open = invite.status === "open";

  const join = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    try {
      if (!user) {
        // No account needed: a guest pass with a name, a diet and allergies. The city is the group's.
        const guest = await api.guest({
          name: name.trim(),
          diet,
          allergens,
          address: { city: invite.restaurant.city },
        });
        setUser(guest);
      }
      onJoined(await api.joinGroup(invite.code));
    } catch (err) {
      toast.show("error", "Could not join", messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell>
      <div className="m-auto w-full max-w-lg py-10">
        <p className="text-center text-sm font-semibold tracking-[0.24em] text-smoke-500 uppercase">Group order</p>
        <h1 className="mt-2 text-center font-display text-4xl text-brass-shine sm:text-5xl">
          {invite.host_name} is ordering from {invite.restaurant.name}
        </h1>
        <p className="mt-3 text-center text-smoke-300">
          {invite.restaurant.cuisine} in {invite.restaurant.city} · {plural(invite.member_count, "person", "people")} in
          so far. Add what you want; {invite.host_name} places one order for everyone.
        </p>

        <div className="panel mt-8 rounded-3xl p-5 sm:p-7">
          {!open ? (
            <p className="text-center text-smoke-300">
              {invite.status === "placed" ? "This group order has already been placed." : "This group order is closed."}
            </p>
          ) : user ? (
            <div className="flex flex-col items-center gap-4 text-center">
              <p className="text-smoke-300">
                You will join as <strong className="text-smoke-50">{user.name || "Guest"}</strong> (
                {dietLabel(user.diet)}
                {user.allergens.length
                  ? `, no ${user.allergens.map((a) => allergenLabel(a).toLowerCase()).join(", ")}`
                  : ""}
                ). The menu will be checked against that.
              </p>
              <Button busy={busy} onClick={() => void join()}>
                <Users className="size-4" aria-hidden />
                Join the group order
              </Button>
            </div>
          ) : (
            <form onSubmit={join} className="flex flex-col gap-5">
              <Field label="Your name" hint="What your friends will see next to your dishes.">
                {(field) => (
                  <Input
                    {...field}
                    value={name}
                    maxLength={40}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Rahul"
                  />
                )}
              </Field>
              <div>
                <p className="mb-2 text-sm font-semibold text-smoke-100">What do you eat?</p>
                <DietPicker value={diet} onChange={setDiet} />
              </div>
              <div>
                <p className="mb-2 text-sm font-semibold text-smoke-100">Any allergies?</p>
                <AllergenPicker value={allergens} onChange={setAllergens} />
              </div>
              <Button type="submit" busy={busy} disabled={name.trim().length < 1 || !diet}>
                <Users className="size-4" aria-hidden />
                Join the group order
              </Button>
              <p className="text-center text-xs text-smoke-500">
                No account needed. Your diet and allergies are yours alone: your friends see only your name and dishes.
              </p>
            </form>
          )}
        </div>
      </div>
    </Shell>
  );
}

/* ---------------------------------- the room ------------------------------- */

const noSubscribe = () => () => undefined;

function Room({ initial }: { initial: GroupView }) {
  const toast = useToast();
  const [group, setGroupState] = useState(initial);
  const [menu, setMenu] = useState<MenuView | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [live, setLive] = useState(true);
  const [bill, setBill] = useState<GroupPreviewView | null>(null);
  const code = group.code;
  const origin = useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => "",
  );

  // Every new view, from an action or from the stream, comes through here; what others did becomes a toast.
  const latest = useRef(initial);
  const accept = useCallback(
    (next: GroupView) => {
      if (next.version < latest.current.version) return; // an old answer arriving late
      for (const line of changesBetween(latest.current, next)) toast.show("ok", line);
      latest.current = next;
      setGroupState(next);
    },
    [toast],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .menu(initial.restaurant.id)
      .then((m) => !cancelled && setMenu(m))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [initial.restaurant.id]);

  // The shared cart, pushed. If the stream cannot be kept open, ask every few seconds instead.
  useEffect(() => {
    if (!live || !("EventSource" in window)) {
      const timer = setInterval(() => {
        if (document.visibilityState === "hidden") return;
        api
          .group(code)
          .then(accept)
          .catch(() => undefined);
      }, 3000);
      return () => clearInterval(timer);
    }
    const source = new EventSource(api.groupEventsUrl(code));
    let failures = 0;
    const onView = (event: MessageEvent<string>) => {
      failures = 0;
      accept(JSON.parse(event.data) as GroupView);
    };
    source.addEventListener("snapshot", onView);
    source.addEventListener("update", onView);
    source.onerror = () => {
      if (++failures >= 4) {
        source.close();
        setLive(false);
      }
    };
    return () => source.close();
  }, [code, live, accept]);

  const act = async (key: string, run: () => Promise<GroupView>, failed: string) => {
    setPending(key);
    try {
      accept(await run());
    } catch (err) {
      const blocked = err instanceof ApiError && (err.code === "ALLERGEN_CONFLICT" || err.code === "DIET_VIOLATION");
      toast.show(blocked ? "blocked" : "error", failed, messageOf(err).replace(/\s*It was NOT added.*$/, ""));
    } finally {
      setPending(null);
    }
  };

  const you = group.members.find((m) => m.is_you)!;
  const open = group.status === "open";
  const link = shareUrl(origin, group);

  return (
    <Shell>
      <section className="mt-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
            Group order
            {open && (
              <span className="inline-flex items-center gap-1 font-normal tracking-normal text-mint-400 normal-case">
                <Radio className="size-3 animate-pulse" aria-hidden />
                {live ? "live" : "checking every few seconds"}
              </span>
            )}
          </p>
          <h1 className="mt-1 font-display text-3xl text-brass-shine sm:text-4xl">{group.restaurant.name}</h1>
          <p className="text-sm text-smoke-300">
            {group.restaurant.cuisine} · hosted by {group.is_host ? "you" : group.host.name}
            {group.delivery
              ? ` · delivering to ${[group.delivery.area, group.delivery.city].filter(Boolean).join(", ")}`
              : ""}
          </p>
        </div>
        {open && <ShareLink link={link} />}
      </section>

      <div className="mt-6 grid flex-1 gap-5 lg:grid-cols-[1fr_24rem]">
        <section aria-label="Menu" className="min-w-0">
          {group.status === "placed" && group.order ? (
            <Placed group={group} />
          ) : group.status === "closed" ? (
            <div className="panel rounded-3xl p-6 text-center text-smoke-300">
              <Lock className="mx-auto size-6 text-smoke-500" aria-hidden />
              <p className="mt-2">This group order is closed. Nothing was ordered.</p>
            </div>
          ) : (
            <Menu
              menu={menu}
              you={you}
              pending={pending}
              onAdd={(dish) => void act(dish.id, () => api.addGroupItem(code, dish.id), `${dish.name} was not added`)}
            />
          )}
        </section>

        <aside aria-label="The shared order" className="panel flex h-fit flex-col rounded-3xl p-4 lg:sticky lg:top-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-2xl text-smoke-50">Sabki thali</h2>
            <span className="flex -space-x-2">
              {group.members.slice(0, 5).map((m) => (
                <span
                  key={m.id}
                  title={m.name}
                  className={`grid size-8 place-items-center rounded-full border-2 border-night-900 text-[11px] font-bold ${
                    m.is_you ? "bg-saffron-500 text-night-950" : "bg-night-600 text-smoke-100"
                  }`}
                >
                  {initials(m.name)}
                </span>
              ))}
            </span>
          </div>
          <Ornament className="pt-2" />

          <ul className="mt-3 flex flex-col gap-4">
            {group.members.map((m) => (
              <li key={m.id}>
                <div className="flex items-baseline justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-smoke-50">
                    {m.is_host && <Crown className="size-3.5 text-brass-300" aria-label="Host" />}
                    {m.name}
                    {m.is_you && <span className="font-normal text-smoke-500">(you)</span>}
                  </p>
                  <span className="font-mono text-sm text-brass-300">{rupees(m.subtotal)}</span>
                </div>
                {m.items.length === 0 ? (
                  <p className="mt-0.5 text-xs text-smoke-600">Nothing yet</p>
                ) : (
                  <ul className="mt-1 flex flex-col gap-1.5">
                    {m.items.map((item) => (
                      <li key={item.dish_id} className="flex items-center gap-2 text-sm">
                        <VegMark type={item.veg_type} />
                        <span
                          className={`min-w-0 flex-1 truncate ${item.safe_for_them ? "text-smoke-200" : "text-chilli-400"}`}
                        >
                          {item.name}
                          {!item.safe_for_them && " (no longer fits their profile)"}
                        </span>
                        {open && m.is_you ? (
                          <Stepper
                            quantity={item.quantity}
                            busy={pending === `q:${item.dish_id}`}
                            onChange={(q) =>
                              void act(
                                `q:${item.dish_id}`,
                                () => api.setGroupItem(code, item.dish_id, q),
                                "Could not change that",
                              )
                            }
                          />
                        ) : (
                          <span className="font-mono text-xs text-smoke-400">× {item.quantity}</span>
                        )}
                        {open && group.is_host && !m.is_you && (
                          <button
                            type="button"
                            aria-label={`Remove ${m.name}'s ${item.name}`}
                            onClick={() =>
                              void act(
                                `r:${m.id}:${item.dish_id}`,
                                () => api.setGroupItem(code, item.dish_id, 0, m.id),
                                "Could not remove that",
                              )
                            }
                            className="cursor-pointer rounded-md p-1 text-smoke-600 hover:bg-chilli-500/15 hover:text-chilli-400"
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>

          <div className="mt-4 flex items-baseline justify-between border-t border-white/8 pt-3">
            <span className="text-sm text-smoke-400">
              {plural(group.item_count, "item")} · {plural(group.members.length, "person", "people")} · no delivery fee
            </span>
            <span className="font-mono text-2xl font-semibold text-brass-300">{rupees(group.total)}</span>
          </div>

          {open &&
            group.notices.map((n) => (
              <p
                key={n.code + n.message}
                className="mt-2 flex items-start gap-2 rounded-xl bg-chilli-500/10 px-3 py-2 text-xs text-chilli-400"
              >
                <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {n.message.replace(/\s*Tell the user before going further\./, "").replace(/the user/g, "you")}
              </p>
            ))}

          {open && group.is_host && (
            <div className="mt-4 flex flex-col gap-2">
              <Button
                busy={pending === "preview"}
                disabled={group.item_count === 0}
                onClick={async () => {
                  setPending("preview");
                  try {
                    const preview = await api.previewGroup(code);
                    accept(preview.group);
                    setBill(preview);
                  } catch (err) {
                    toast.show("error", "The bill could not be drawn up", messageOf(err));
                  } finally {
                    setPending(null);
                  }
                }}
              >
                <ReceiptText className="size-4" aria-hidden />
                Show me the bill
              </Button>
              <button
                type="button"
                onClick={() => void act("close", () => api.closeGroup(code), "Could not close it")}
                className="cursor-pointer text-center text-xs text-smoke-500 hover:text-chilli-400"
              >
                Close this group order without ordering
              </button>
            </div>
          )}
          {open && !group.is_host && (
            <p className="mt-4 rounded-xl bg-white/4 px-3 py-2 text-center text-xs text-smoke-400">
              {group.host.name} will check the bill and place the order for everyone.
            </p>
          )}
        </aside>
      </div>

      {bill && (
        <Checkout
          bill={bill}
          current={group}
          onClose={() => setBill(null)}
          onPlaced={(placed) => {
            setBill(null);
            accept(placed);
            toast.show(
              "ok",
              "Order placed",
              `${rupees(placed.total)} for ${plural(placed.members.length, "person", "people")}.`,
            );
          }}
        />
      )}
    </Shell>
  );
}

function ShareLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex max-w-full items-center gap-2 rounded-2xl border border-brass-500/30 bg-night-900/70 p-1.5 pl-3">
      <span className="min-w-0 truncate font-mono text-xs text-smoke-300">{link.replace(/^https?:\/\//, "")}</span>
      <Button
        size="sm"
        variant="brass"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          } catch {
            /* clipboard blocked: the link is on screen to copy by hand */
          }
        }}
      >
        {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        {copied ? "Copied" : "Copy invite link"}
      </Button>
    </div>
  );
}

function Stepper({ quantity, busy, onChange }: { quantity: number; busy: boolean; onChange: (q: number) => void }) {
  const button =
    "grid size-6 cursor-pointer place-items-center rounded-md border border-white/10 text-smoke-300 hover:border-brass-400/60 hover:text-smoke-50 disabled:opacity-40";
  return (
    <span className="flex items-center gap-1.5">
      <button
        type="button"
        className={button}
        disabled={busy}
        aria-label="One fewer"
        onClick={() => onChange(quantity - 1)}
      >
        {quantity === 1 ? <X className="size-3" aria-hidden /> : <Minus className="size-3" aria-hidden />}
      </button>
      <span className="w-4 text-center font-mono text-xs text-smoke-100">{quantity}</span>
      <button
        type="button"
        className={button}
        disabled={busy || quantity >= 50}
        aria-label="One more"
        onClick={() => onChange(quantity + 1)}
      >
        <Plus className="size-3" aria-hidden />
      </button>
    </span>
  );
}

function Menu({
  menu,
  you,
  pending,
  onAdd,
}: {
  menu: MenuView | null;
  you: GroupView["members"][number];
  pending: string | null;
  onAdd: (dish: DishView) => void;
}) {
  if (!menu)
    return (
      <div className="panel grid place-items-center rounded-3xl p-10">
        <Spinner label="Fetching the menu" />
      </div>
    );
  const mine = new Map(you.items.map((i) => [i.dish_id, i.quantity]));
  return (
    <div className="panel rounded-3xl p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-2xl text-smoke-50">The menu, for you</h2>
        <p className="text-xs text-smoke-500">
          {menu.counts.safe_for_you} of {menu.counts.total} dishes fit your diet and allergies
        </p>
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {menu.dishes.map((dish) => (
          <li
            key={dish.id}
            className={`flex items-center gap-3 rounded-2xl border px-3 py-2.5 ${
              dish.safe_for_you ? "border-white/8 bg-night-900/40" : "border-white/5 bg-night-950/40 opacity-60"
            }`}
          >
            <Plate dish={dish.name} className="size-10" dim={!dish.safe_for_you} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-smoke-50">
                <VegMark type={dish.veg_type} />
                <span className="truncate">{dish.name}</span>
              </p>
              <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-smoke-500">
                {dish.safe_for_you && dish.spice_level > 0 && <Spice level={dish.spice_level} />}
                {dish.safe_for_you
                  ? [
                      `${dish.rating.toFixed(1)}★`,
                      dish.allergens.length
                        ? `contains ${dish.allergens.map((a) => allergenLabel(a).toLowerCase()).join(", ")}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : `Not for you: ${(dish.blocked_reasons ?? []).map((r) => r.message).join(" ")}`}
              </p>
            </div>
            <span className="shrink-0 font-mono text-sm text-brass-300">{rupees(dish.price)}</span>
            {dish.safe_for_you ? (
              <Button size="sm" variant="brass" busy={pending === dish.id} onClick={() => onAdd(dish)}>
                <Plus className="size-3.5" aria-hidden />
                {mine.has(dish.id) ? `Add (${mine.get(dish.id)})` : "Add"}
              </Button>
            ) : (
              <ShieldAlert className="size-4 shrink-0 text-chilli-400" aria-label="Blocked for you" />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Placed({ group }: { group: GroupView }) {
  const order = group.order!;
  const done = order.status === "DELIVERED" || order.status === "CANCELLED";
  return (
    <div className="panel rounded-3xl p-5">
      <p className="text-[11px] font-semibold tracking-[0.2em] text-smoke-500 uppercase">
        {order.status === "CANCELLED" ? "Order cancelled" : "Order placed for everyone"}
      </p>
      <h2 className="mt-1 font-display text-3xl text-brass-300">{rupees(order.total)}</h2>
      <p className="text-sm text-smoke-300">{order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
      <div className="mt-5">
        <StatusTrack order={order} />
      </div>
      <p className="mt-4 text-sm text-smoke-300">
        {order.status_message}
        {!done &&
          ` About ${clock(order.seconds_until_delivery)} to ${group.is_host ? "your" : `${group.host.name}'s`} door.`}
      </p>
      <Ornament className="py-4" />
      <p className="text-sm font-semibold text-smoke-50">Who owes what</p>
      <ul className="mt-2 flex flex-col gap-1.5 text-sm">
        {group.members
          .filter((m) => m.subtotal > 0)
          .map((m) => (
            <li key={m.id} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-smoke-200">
                {m.name}
                {m.is_you && " (you)"}
                <span className="text-smoke-500"> · {m.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</span>
              </span>
              <span className="font-mono text-brass-300">{rupees(m.subtotal)}</span>
            </li>
          ))}
      </ul>
    </div>
  );
}

/** The host's bill: everything, split by person, with the same two-step confirmation as any other order. */
function Checkout({
  bill,
  current,
  onClose,
  onPlaced,
}: {
  bill: GroupPreviewView;
  current: GroupView;
  onClose: () => void;
  onPlaced: (group: GroupView) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [second, setSecond] = useState<{ code: string; message: string } | null>(null);
  // Someone changed the group order while the host was reading the bill. The server would refuse it too.
  const stale = current.version !== bill.group.version;
  const group = bill.group;

  const place = async () => {
    setBusy(true);
    setError(null);
    try {
      const placed = await api.placeGroup(group.code, bill.confirmation_id, second?.code);
      onPlaced(placed.group);
    } catch (err) {
      if (err instanceof ApiError && err.code === "RECONFIRMATION_REQUIRED") {
        setSecond({
          code: String(err.details.reconfirmation_code ?? ""),
          message: err.message.replace(/^NOT PLACED YET\.\s*/, ""),
        });
      } else {
        setError(messageOf(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title="The bill for everyone">
      <div className="flex flex-col gap-4">
        <div className="paper rounded-xl px-4 py-3 font-mono text-[13px]">
          <p className="text-center text-sm font-bold tracking-[0.2em] uppercase">{group.restaurant.name}</p>
          {group.members
            .filter((m) => m.items.length > 0)
            .map((m) => (
              <div key={m.id} className="mt-2 border-t border-dashed border-ink-900/25 pt-2">
                <p className="flex justify-between font-bold">
                  <span>{m.name}</span>
                  <span>{rupees(m.subtotal)}</span>
                </p>
                {m.items.map((i) => (
                  <p key={i.dish_id} className="flex justify-between gap-3 opacity-80">
                    <span className="truncate">
                      {i.quantity} × {i.name}
                    </span>
                    <span>{rupees(i.line_total)}</span>
                  </p>
                ))}
              </div>
            ))}
          <p className="mt-2 flex justify-between border-t-2 border-ink-900/60 pt-2 text-base font-bold">
            <span>TOTAL</span>
            <span>{rupees(group.total)}</span>
          </p>
          <p className="mt-1 text-[11px] opacity-70">
            Delivered to your address{group.delivery?.eta_minutes ? `, about ${group.delivery.eta_minutes} min` : ""}.
            Paid through your account.
          </p>
        </div>

        {stale ? (
          <p className="rounded-xl bg-chilli-500/12 px-3 py-2 text-sm text-chilli-400">
            Someone changed the group order while you were reading. Close this and ask for the bill again.
          </p>
        ) : second ? (
          <p className="rounded-xl border border-saffron-500/45 bg-saffron-500/10 px-3 py-2 text-sm text-smoke-100">
            <strong className="text-saffron-400">One more check.</strong> {second.message}
          </p>
        ) : bill.needs_second_confirmation ? (
          <p className="text-xs text-smoke-400">
            This order is above ₹2,000 or over your budget, so Twiggy will ask you to confirm twice.
          </p>
        ) : null}
        {error && <p className="text-sm text-chilli-400">{error}</p>}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Not yet
          </Button>
          <Button busy={busy} disabled={stale} onClick={() => void place()}>
            {second
              ? `Yes, I confirm ${rupees(group.total)}`
              : `Place the order for ${plural(group.members.length, "person", "people")}`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
