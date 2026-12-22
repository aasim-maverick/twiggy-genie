"use client";

import { Check, IndianRupee } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type ProfileInput } from "../lib/api";
import { allergenLabel, dietHint, dietLabel } from "../lib/format";
import type { MetaOptions, PublicUser, VegType } from "../lib/types";
import { Field, Input, Select, TogglePill, VegMark } from "../ui/kit";

/**
 * The profile, as a form: diet, allergens, budget and delivery address.
 * Used by sign-up, the guest pass and the profile page, so the three can
 * never disagree about what a profile is.
 */

export interface ProfileDraft {
  name: string;
  diet: string;
  allergens: string[];
  budget: string;
  city: string;
  area: string;
  line: string;
}

export const emptyDraft: ProfileDraft = { name: "", diet: "", allergens: [], budget: "", city: "", area: "", line: "" };

export const draftFromUser = (user: PublicUser): ProfileDraft => ({
  name: user.name,
  diet: user.diet,
  allergens: [...user.allergens],
  budget: user.default_budget == null ? "" : String(user.default_budget),
  city: user.address?.city ?? "",
  area: user.address?.area ?? "",
  line: user.address?.line ?? "",
});

export function draftToInput(draft: ProfileDraft): ProfileInput {
  const budget = Number(draft.budget);
  return {
    name: draft.name.trim(),
    diet: draft.diet,
    allergens: draft.allergens,
    default_budget: draft.budget.trim() !== "" && Number.isFinite(budget) && budget > 0 ? Math.round(budget) : null,
    address: draft.city ? { city: draft.city, area: draft.area || null, line: draft.line.trim() || null } : null,
  };
}

/** What still stops this draft from being a usable profile, or null. */
export function draftProblem(draft: ProfileDraft): string | null {
  if (!draft.diet) return "Choose what you eat.";
  if (!draft.city) return "Choose your city, so Genie knows which kitchens can reach you.";
  if (draft.budget.trim() !== "" && !(Number(draft.budget) > 0)) return "The budget must be a number above zero.";
  return null;
}

/* The reference data is the same for everyone, so it is fetched once per page load. */
let optionsPromise: Promise<MetaOptions> | null = null;
const FALLBACK_OPTIONS: MetaOptions = {
  diets: ["veg", "jain", "eggetarian", "nonveg"],
  allergens: ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"],
  cities: ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((name) => ({
    name,
    lat: 0,
    lng: 0,
    areas: [],
  })),
};

export function useOptions(): MetaOptions {
  const [options, setOptions] = useState<MetaOptions>(FALLBACK_OPTIONS);
  useEffect(() => {
    optionsPromise ??= api.options().catch(() => {
      optionsPromise = null;
      return FALLBACK_OPTIONS;
    });
    let cancelled = false;
    void optionsPromise.then((o) => !cancelled && setOptions(o));
    return () => {
      cancelled = true;
    };
  }, []);
  return options;
}

const DIET_MARK: Record<string, VegType> = { veg: "veg", jain: "veg", eggetarian: "egg", nonveg: "nonveg" };

export function DietPicker({ value, onChange }: { value: string; onChange: (diet: string) => void }) {
  const { diets } = useOptions();
  return (
    <div role="radiogroup" aria-label="Diet" className="grid grid-cols-2 gap-2.5">
      {diets.map((diet) => {
        const selected = value === diet;
        return (
          <button
            key={diet}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(diet)}
            className={`relative flex cursor-pointer flex-col gap-1 rounded-2xl border p-3.5 text-left transition ${
              selected
                ? "border-brass-400 bg-brass-400/10 shadow-[0_0_0_3px_rgb(232_182_83/0.12)]"
                : "border-night-600 hover:border-smoke-500"
            }`}
          >
            <span className="flex items-center gap-2 text-[15px] font-semibold text-smoke-50">
              <VegMark type={DIET_MARK[diet] ?? "veg"} />
              {dietLabel(diet)}
            </span>
            <span className="text-xs text-smoke-400">{dietHint(diet)}</span>
            {selected && (
              <span className="absolute top-2.5 right-2.5 grid size-5 place-items-center rounded-full bg-brass-400 text-night-950">
                <Check className="size-3.5" strokeWidth={3} aria-hidden />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function AllergenPicker({ value, onChange }: { value: string[]; onChange: (allergens: string[]) => void }) {
  const { allergens } = useOptions();
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Allergens to avoid">
      {allergens.map((a) => (
        <TogglePill
          key={a}
          tone="chilli"
          pressed={value.includes(a)}
          onChange={(on) => onChange(on ? [...value, a] : value.filter((x) => x !== a))}
        >
          {allergenLabel(a)}
        </TogglePill>
      ))}
    </div>
  );
}

const BUDGET_PRESETS = [300, 500, 800, 1500];

export function BudgetField({ value, onChange }: { value: string; onChange: (budget: string) => void }) {
  return (
    <Field label="Usual budget per order" hint="Optional. Genie stays under it, and double-checks before going over.">
      {(props) => (
        <div className="flex flex-col gap-2">
          <div className="relative">
            <IndianRupee className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-smoke-500" />
            <Input
              {...props}
              inputMode="numeric"
              placeholder="No limit"
              value={value}
              onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
              className="pl-9"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {BUDGET_PRESETS.map((n) => (
              <TogglePill key={n} pressed={value === String(n)} onChange={(on) => onChange(on ? String(n) : "")}>
                ₹{n.toLocaleString("en-IN")}
              </TogglePill>
            ))}
          </div>
        </div>
      )}
    </Field>
  );
}

export function AddressFields({
  draft,
  onChange,
}: {
  draft: ProfileDraft;
  onChange: (patch: Partial<ProfileDraft>) => void;
}) {
  const { cities } = useOptions();
  const areas = cities.find((c) => c.name === draft.city)?.areas ?? [];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="City" hint="Twiggy delivers in six cities.">
        {(props) => (
          <Select {...props} value={draft.city} onChange={(e) => onChange({ city: e.target.value, area: "" })}>
            <option value="">Choose a city</option>
            {cities.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Area" hint="Sharpens the delivery time.">
        {(props) => (
          <Select
            {...props}
            value={draft.area}
            disabled={areas.length === 0}
            onChange={(e) => onChange({ area: e.target.value })}
          >
            <option value="">{draft.city ? "City centre" : "Choose a city first"}</option>
            {areas.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="sm:col-span-2">
        <Field label="Flat, street" hint="Optional. Shown on the bill before you confirm.">
          {(props) => (
            <Input
              {...props}
              autoComplete="street-address"
              placeholder="Flat 12, 5th Cross"
              maxLength={200}
              value={draft.line}
              onChange={(e) => onChange({ line: e.target.value })}
            />
          )}
        </Field>
      </div>
    </div>
  );
}
