"use client";

import { SlidersHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageOf, type ProfileInput } from "../lib/api";
import { allergenLabel, dietLabel, rupees } from "../lib/format";
import type { VegType } from "../lib/types";
import { useSession } from "../session";
import { Plate } from "../brand/Food";
import { Button, Dialog, VegMark } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
  AddressFields,
  AllergenPicker,
  BudgetField,
  DietPicker,
  draftProblem,
  draftToInput,
  emptyDraft,
  type ProfileDraft,
} from "./profile-fields";

/**
 * One-click ways in, with no email or password: pick a ready-made eater or
 * describe your own. Each creates a real, private user on the server.
 */

interface Persona {
  name: string;
  line: string;
  mark: VegType;
  /** What this eater would order, for the picture on the card. */
  dish: string;
  profile: ProfileInput;
}

const PERSONAS: Persona[] = [
  {
    name: "Asha",
    line: "Vegetarian with a peanut allergy",
    mark: "veg",
    dish: "Masala Dosa",
    profile: { name: "Asha", diet: "veg", allergens: ["peanut"], default_budget: 500, address: { city: "Bengaluru" } },
  },
  {
    name: "Kabir",
    line: "Eats everything, allergic to shellfish",
    mark: "nonveg",
    dish: "Hyderabadi Chicken Biryani",
    profile: {
      name: "Kabir",
      diet: "nonveg",
      allergens: ["shellfish"],
      default_budget: 800,
      address: { city: "Hyderabad" },
    },
  },
  {
    name: "Meera",
    line: "Jain, avoids dairy",
    mark: "veg",
    dish: "Idli Sambar",
    profile: { name: "Meera", diet: "jain", allergens: ["dairy"], default_budget: 400, address: { city: "Pune" } },
  },
];

export function GuestPass({ next = "/genie" }: { next?: string }) {
  const router = useRouter();
  const { setUser } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft>({ ...emptyDraft, name: "Guest" });

  async function enter(key: string, profile: ProfileInput) {
    setBusy(key);
    try {
      setUser(await api.guest(profile));
      router.push(next);
    } catch (err) {
      toast.show("error", "Could not open a guest pass", messageOf(err));
      setBusy(null);
    }
  }

  const problem = draftProblem(draft);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {PERSONAS.map((p) => (
          <button
            key={p.name}
            type="button"
            disabled={busy !== null}
            onClick={() => enter(p.name, p.profile)}
            className="panel group flex cursor-pointer flex-col gap-2 rounded-2xl p-4 text-left transition hover:-translate-y-0.5 hover:border-brass-400/60 disabled:cursor-wait disabled:opacity-60"
          >
            <span className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-display text-xl text-brass-300">
                <VegMark type={p.mark} />
                {p.name}
              </span>
              <Plate
                dish={p.dish}
                className="-my-2 size-12 transition-transform duration-300 group-hover:scale-110 group-hover:rotate-12"
              />
            </span>
            <span className="text-sm text-smoke-300">{p.line}</span>
            <span className="mt-auto flex flex-wrap gap-1.5 pt-1 text-xs text-smoke-400">
              <span className="rounded-full bg-white/5 px-2 py-0.5">{dietLabel(p.profile.diet!)}</span>
              {p.profile.allergens!.map((a) => (
                <span key={a} className="rounded-full bg-chilli-500/15 px-2 py-0.5 text-chilli-400">
                  no {allergenLabel(a).toLowerCase()}
                </span>
              ))}
              <span className="rounded-full bg-white/5 px-2 py-0.5">{p.profile.address!.city}</span>
              <span className="rounded-full bg-white/5 px-2 py-0.5">{rupees(p.profile.default_budget!)}</span>
            </span>
            {busy === p.name && <span className="text-xs text-brass-300">Opening the lamp…</span>}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => setCustom(true)}
        className="inline-flex cursor-pointer items-center gap-2 self-start rounded-lg px-1 py-1 text-sm text-smoke-400 hover:text-brass-300"
      >
        <SlidersHorizontal className="size-4" aria-hidden />
        Or set your own diet, allergies, city and budget
      </button>

      <Dialog open={custom} onClose={() => setCustom(false)} title="Your own guest pass" wide>
        <form
          className="flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (!problem) void enter("custom", draftToInput(draft));
          }}
        >
          <section className="flex flex-col gap-2.5">
            <h3 className="text-sm font-semibold text-smoke-100">What do you eat?</h3>
            <DietPicker value={draft.diet} onChange={(diet) => setDraft({ ...draft, diet })} />
          </section>
          <section className="flex flex-col gap-2.5">
            <h3 className="text-sm font-semibold text-smoke-100">Anything you are allergic to?</h3>
            <AllergenPicker value={draft.allergens} onChange={(allergens) => setDraft({ ...draft, allergens })} />
          </section>
          <AddressFields draft={draft} onChange={(patch) => setDraft({ ...draft, ...patch })} />
          <BudgetField value={draft.budget} onChange={(budget) => setDraft({ ...draft, budget })} />
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-smoke-400">{problem ?? "Ready when you are."}</p>
            <Button type="submit" disabled={problem !== null} busy={busy === "custom"}>
              Enter as a guest
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
