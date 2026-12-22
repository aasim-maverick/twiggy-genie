"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { GuestPass } from "../auth/GuestPass";
import { useSession } from "../session";
import { buttonClass } from "../ui/button-class";

/** The landing page's calls to action, which depend on whether someone is signed in. */

export function HeroActions() {
  const { status, user } = useSession();
  if (status === "signed-in") {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/genie" className={buttonClass("primary", "lg")}>
          Open Genie{user?.name ? `, ${user.name}` : ""}
          <ArrowRight className="size-4" aria-hidden />
        </Link>
        <Link href="/profile" className={buttonClass("brass", "lg")}>
          Profile and tokens
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Link href="/signup" className={buttonClass("primary", "lg")}>
        Rub the lamp
        <ArrowRight className="size-4" aria-hidden />
      </Link>
      <Link href="/login" className={buttonClass("brass", "lg")}>
        Log in
      </Link>
    </div>
  );
}

export function GuestEntrance() {
  const { status } = useSession();
  if (status === "signed-in") return null;
  return (
    <section aria-labelledby="guest-title" className="flex flex-col gap-4">
      <div>
        <h2 id="guest-title" className="font-display text-3xl text-smoke-50">
          Try it in one tap
        </h2>
        <p className="mt-1 text-smoke-400">
          No sign-up. Pick an eater and you get a private account with that profile, ready to order.
        </p>
      </div>
      <GuestPass />
    </section>
  );
}
