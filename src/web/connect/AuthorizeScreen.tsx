"use client";

import { ArrowRight, CircleAlert, CornerDownLeft, PlugZap } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Lamp } from "@/web/brand/Lamp";
import { api, messageOf } from "@/web/lib/api";
import { authorizeParamsFrom, isSafeRedirect, staysOnPage, type AuthorizationReview } from "@/web/lib/connect";
import { useSession } from "@/web/session";
import { buttonClass } from "@/web/ui/button-class";
import { Button, LampLoader } from "@/web/ui/kit";
import { Powers, Shell } from "./shared";

/**
 * The consent page: /oauth/authorize.
 *
 * An assistant sends the user here. The page asks the server whether the
 * request is genuine, shows who is asking and what they would be able to do,
 * and sends the user's yes or no back. The server decides everything; this
 * page only displays and forwards.
 */
export function AuthorizeScreen() {
  const search = useSearchParams();
  const params = useMemo(() => authorizeParamsFrom(search), [search]);
  const here = `/oauth/authorize?${search.toString()}`;
  const { status, user, logout } = useSession();

  const [review, setReview] = useState<AuthorizationReview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [leftFor, setLeftFor] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .reviewAuthorization(params)
      .then((r) => !cancelled && setReview(r))
      .catch((err) => !cancelled && setFailure(messageOf(err)));
    return () => {
      cancelled = true;
    };
  }, [params]);

  const leave = (target: string) => {
    if (!isSafeRedirect(target)) {
      setFailure("The app asked to be reached at an address this page will not open.");
      return;
    }
    setLeftFor(target);
    window.location.assign(target);
  };

  // An error the app should hear about goes back to the app, as the standard says.
  const errorRedirect = review?.status === "error" ? review.redirect_to : null;
  useEffect(() => {
    if (errorRedirect && isSafeRedirect(errorRedirect)) window.location.replace(errorRedirect);
  }, [errorRedirect]);

  async function decide(approve: boolean) {
    setBusy(approve ? "allow" : "deny");
    try {
      leave((await api.decideAuthorization(approve, params)).redirect_to);
    } catch (err) {
      setFailure(messageOf(err));
      setBusy(null);
    }
  }

  if (failure) return <Problem title="That did not work" message={failure} />;
  if (!review || status === "loading") return <LampLoader label="Checking who is asking…" />;

  if (review.status === "error") {
    return errorRedirect ? (
      <LampLoader label="Sending you back to the app…" />
    ) : (
      <Problem
        title="This request cannot be trusted"
        message={`${review.message} Nothing was shared. If you were trying to connect an assistant, start again from that assistant.`}
      />
    );
  }

  const { app } = review;

  if (leftFor) {
    return (
      <Shell>
        <div className="m-auto max-w-md py-10 text-center">
          <Lamp className="mx-auto size-20" />
          <h1 className="mt-4 font-display text-4xl text-brass-shine">Back to {app.name}</h1>
          <p className="mt-3 text-smoke-300">
            {staysOnPage(leftFor) || app.returns_to === "an app on this computer"
              ? "Your answer has been handed over. You can close this tab and return to the app."
              : "Taking you back now."}
          </p>
          <a href={leftFor} className={buttonClass("brass", "md", "mt-6")}>
            <CornerDownLeft className="size-4" aria-hidden />
            Nothing happened? Go back by hand
          </a>
        </div>
      </Shell>
    );
  }

  return (
    <Shell back={false}>
      <main className="m-auto w-full max-w-2xl py-8">
        <p className="text-center text-xs font-semibold tracking-[0.24em] text-smoke-500 uppercase">
          An assistant is at the door
        </p>
        <h1 className="mt-2 text-center font-display text-4xl leading-tight text-brass-shine sm:text-5xl">
          Let {app.name} order on Twiggy for you?
        </h1>

        <section aria-label="Who is asking" className="panel mt-7 rounded-3xl p-5 sm:p-6">
          <div className="flex items-start gap-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brass-400/12 text-brass-300">
              <PlugZap className="size-6" aria-hidden />
            </span>
            <dl className="min-w-0 flex-1 text-sm">
              <dt className="text-[11px] font-semibold tracking-[0.18em] text-smoke-500 uppercase">It calls itself</dt>
              <dd className="truncate text-lg font-semibold text-smoke-50">{app.name}</dd>
              <dt className="mt-3 text-[11px] font-semibold tracking-[0.18em] text-smoke-500 uppercase">
                After you decide, you go back to
              </dt>
              <dd className="font-mono text-base break-all text-saffron-300">{app.returns_to}</dd>
            </dl>
          </div>
          <p className="mt-4 flex gap-2 rounded-xl bg-night-950/50 p-3 text-[13px] leading-relaxed text-smoke-300">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-brass-300" aria-hidden />
            <span>
              Any app can choose any name. The address above is the part Twiggy has checked. Continue only if you
              started this yourself, from an app that lives there.
            </span>
          </p>
        </section>

        <div className="mt-4">
          <Powers app={app.name} />
        </div>

        {status === "signed-in" && user ? (
          <section aria-label="Your decision" className="panel mt-4 rounded-3xl p-5 sm:p-6">
            <p className="text-sm text-smoke-300">
              Signed in as <strong className="text-smoke-50">{user.name || "Guest"}</strong>
              {user.email ? ` (${user.email})` : " (guest pass)"}.{" "}
              <button
                type="button"
                className="cursor-pointer font-semibold text-brass-300 hover:underline"
                onClick={() => void logout()}
              >
                Use another account
              </button>
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button size="lg" busy={busy === "allow"} disabled={busy !== null} onClick={() => void decide(true)}>
                Allow
                <ArrowRight className="size-4" aria-hidden />
              </Button>
              <Button
                size="lg"
                variant="ghost"
                busy={busy === "deny"}
                disabled={busy !== null}
                onClick={() => void decide(false)}
              >
                Don&apos;t allow
              </Button>
            </div>
            <p className="mt-4 text-xs text-smoke-500">
              You can disconnect it at any time from{" "}
              <Link href="/connect#apps" className="text-brass-300 hover:underline">
                Connected apps
              </Link>
              . It stops working that instant.
            </p>
          </section>
        ) : (
          <section aria-label="Sign in first" className="panel mt-4 rounded-3xl p-5 text-center sm:p-6">
            <p className="text-smoke-300">Sign in to Twiggy first, so we know whose kitchen this is.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-3">
              <Link href={`/login?next=${encodeURIComponent(here)}`} className={buttonClass("primary", "lg")}>
                Log in
              </Link>
              <Link href={`/signup?next=${encodeURIComponent(here)}`} className={buttonClass("brass", "lg")}>
                Create an account
              </Link>
            </div>
            <p className="mt-3 text-xs text-smoke-500">
              No account? The log in page also offers a guest pass. You come straight back here afterwards.
            </p>
          </section>
        )}
      </main>
    </Shell>
  );
}

function Problem({ title, message }: { title: string; message: string }) {
  return (
    <Shell>
      <div className="m-auto max-w-md py-10 text-center">
        <h1 className="font-display text-4xl text-brass-shine">{title}</h1>
        <p className="mt-3 text-smoke-300">{message}</p>
        <Link href="/connect" className={buttonClass("brass", "md", "mt-6")}>
          How connecting works
        </Link>
      </div>
    </Shell>
  );
}
