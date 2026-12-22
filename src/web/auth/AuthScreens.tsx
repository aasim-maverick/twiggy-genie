"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Lamp } from "../brand/Lamp";
import { ApiError, api, messageOf } from "../lib/api";
import { useSession } from "../session";
import { Button, Field, Input, Ornament, Wordmark } from "../ui/kit";
import { GuestPass } from "./GuestPass";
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

/** Only ever send people to a page of this site after signing in. */
function safeNext(raw: string | null): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/genie";
}

/** Sends someone who is already signed in straight on. */
function useRedirectIfSignedIn(next: string) {
  const router = useRouter();
  const { status } = useSession();
  useEffect(() => {
    if (status === "signed-in") router.replace(next);
  }, [status, next, router]);
}

function AuthShell({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <main className="mx-auto grid w-full max-w-6xl flex-1 gap-10 px-5 py-8 lg:grid-cols-[1fr_1.15fr] lg:py-12">
      <aside className="flex flex-col gap-8 lg:sticky lg:top-12 lg:self-start">
        <Wordmark />
        <div className="hidden flex-col gap-6 lg:flex">
          <Lamp className="animate-float h-56 w-64" smoke />
          <p className="max-w-sm font-display text-4xl leading-tight text-brass-shine">
            Farmaiye, aaka. What shall I conjure tonight?
          </p>
          <p className="max-w-sm text-smoke-400">
            Tell Genie what you feel like. It finds the dish, respects your diet and allergies, shows you the bill, and
            orders only after you say yes.
          </p>
        </div>
      </aside>
      <section className="panel flex flex-col gap-6 rounded-3xl p-6 sm:p-8">
        <header className="flex flex-col gap-2">
          <h1 className="font-display text-3xl text-smoke-50">{title}</h1>
          <p className="text-smoke-400">{lead}</p>
        </header>
        {children}
      </section>
    </main>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-xl border border-chilli-500/40 bg-chilli-500/10 px-3.5 py-2.5 text-sm text-chilli-400"
    >
      {message}
    </p>
  );
}

export function LoginScreen() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const { setUser } = useSession();
  useRedirectIfSignedIn(next);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setUser(await api.login(email, password));
      router.push(next);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Welcome back" lead="Log in and Genie picks up where you left off.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Email">
          {(props) => (
            <Input
              {...props}
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="asha@example.com"
            />
          )}
        </Field>
        <Field label="Password">
          {(props) => (
            <Input
              {...props}
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </Field>
        <FormError message={error} />
        <Button type="submit" size="lg" busy={busy}>
          Log in
        </Button>
      </form>
      <p className="text-sm text-smoke-400">
        New here?{" "}
        <Link
          href={`/signup?next=${encodeURIComponent(next)}`}
          className="font-semibold text-brass-300 hover:underline"
        >
          Create an account
        </Link>
      </p>
      <Ornament />
      <div className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-smoke-100">Just looking? Enter as a guest, no sign-up.</h2>
        <GuestPass next={next} />
      </div>
    </AuthShell>
  );
}

export function SignupScreen() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const { setUser } = useSession();
  useRedirectIfSignedIn(next);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ email?: string; password?: string }>({});
  const patch = (p: Partial<ProfileDraft>) => setDraft((d) => ({ ...d, ...p }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = draftProblem(draft);
    setFieldError({});
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      setUser(await api.signup({ email, password, ...draftToInput(draft) }));
      router.push(next);
    } catch (err) {
      if (err instanceof ApiError && err.code === "EMAIL_TAKEN") setFieldError({ email: err.message });
      else if (err instanceof ApiError && /password/i.test(err.message)) setFieldError({ password: err.message });
      else setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Three wishes, then dinner"
      lead="Tell Genie who you are, what you eat and where you live. It remembers, so you never repeat yourself."
    >
      <form onSubmit={submit} className="flex flex-col gap-8">
        <Wish number={1} title="Who are you?">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" hint="What Genie calls you.">
              {(props) => (
                <Input
                  {...props}
                  autoComplete="given-name"
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => patch({ name: e.target.value })}
                  placeholder="Asha"
                />
              )}
            </Field>
            <Field label="Email" error={fieldError.email}>
              {(props) => (
                <Input
                  {...props}
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="asha@example.com"
                />
              )}
            </Field>
            <div className="sm:col-span-2">
              <Field label="Password" hint="At least 8 characters." error={fieldError.password}>
                {(props) => (
                  <Input
                    {...props}
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                )}
              </Field>
            </div>
          </div>
        </Wish>

        <Wish number={2} title="What do you eat?">
          <DietPicker value={draft.diet} onChange={(diet) => patch({ diet })} />
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-smoke-300">Allergic to anything?</p>
            <AllergenPicker value={draft.allergens} onChange={(allergens) => patch({ allergens })} />
            <p className="text-xs text-smoke-500">
              These are enforced by Twiggy itself, not just remembered by the AI: a dish that contains one cannot be
              added to your cart by anyone.
            </p>
          </div>
        </Wish>

        <Wish number={3} title="Where, and how much?">
          <AddressFields draft={draft} onChange={patch} />
          <BudgetField value={draft.budget} onChange={(budget) => patch({ budget })} />
        </Wish>

        <FormError message={error} />
        <Button type="submit" size="lg" busy={busy}>
          Create my account
        </Button>
      </form>
      <p className="text-sm text-smoke-400">
        Already have an account?{" "}
        <Link href={`/login?next=${encodeURIComponent(next)}`} className="font-semibold text-brass-300 hover:underline">
          Log in
        </Link>
      </p>
    </AuthShell>
  );
}

function Wish({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="mb-4 flex items-center gap-3">
        <span className="grid size-8 place-items-center rounded-full border border-brass-500/60 font-display text-lg text-brass-300">
          {number}
        </span>
        <span className="text-lg font-semibold text-smoke-50">{title}</span>
      </legend>
      {children}
    </fieldset>
  );
}
