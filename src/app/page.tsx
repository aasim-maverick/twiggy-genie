import { BookOpen, Bot, CodeXml, PlugZap, ShieldCheck, Sparkles, Store } from "lucide-react";
import Link from "next/link";
import { Plate } from "@/web/brand/Food";
import { Lamp } from "@/web/brand/Lamp";
import { Spread } from "@/web/landing/Spread";
import { GuestEntrance, HeroActions } from "@/web/landing/Hero";
import { Ornament, Wordmark } from "@/web/ui/kit";

const PIECES = [
  {
    icon: Store,
    title: "Twiggy Commerce API",
    body: "120 restaurants and 3,000 dishes in six cities. Search with real delivery estimates, carts, orders and a kitchen that simulates every stage.",
    href: "/api/docs",
    link: "Read the API reference",
  },
  {
    icon: PlugZap,
    title: "Twiggy MCP server",
    body: "The same catalogue, cart and orders as typed tools at /mcp. Paste one address into Claude, ChatGPT or Cursor, sign in, approve: no token to copy.",
    href: "/connect",
    link: "Connect your assistant",
  },
  {
    icon: Bot,
    title: "Genie",
    body: "Twiggy's own agent, ordering through those very MCP tools. Streaming replies, every tool call in view, a live cart beside the chat.",
    href: "/genie",
    link: "Open Genie",
  },
];

const PROMISES = [
  ["Your allergies are a wall, not a note", "A dish containing your allergen cannot enter your cart, whoever asks."],
  ["No yes, no order", "Placing needs a confirmation id that only a preview of this exact cart can produce."],
  ["Asks twice above ₹2,000", "And when an order goes over your budget. The second yes must come from you."],
  ["Menus cannot give orders", "Text planted in restaurant descriptions is stripped before any assistant reads it."],
];

/** The plates that float around the lamp. Positions are fixed, so nothing jumps when the page wakes up. */
const WISHES = [
  { dish: "Masala Dosa", at: "-top-2 left-0 sm:left-2", size: "size-20 sm:size-24", delay: "-1s" },
  { dish: "Hyderabadi Chicken Biryani", at: "right-0 bottom-0 sm:-right-2", size: "size-20 sm:size-28", delay: "-3s" },
  { dish: "Pani Puri", at: "top-2 right-4 sm:right-8", size: "size-14 sm:size-16", delay: "-5s" },
  { dish: "Gulab Jamun", at: "bottom-4 left-4 sm:left-10", size: "size-12 sm:size-16", delay: "-2s" },
];

const NAV_LINK = "rounded-lg px-2 py-2 text-smoke-300 hover:bg-white/5 hover:text-smoke-50 sm:px-3";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-16 px-5 py-8 sm:gap-20">
      <header className="flex items-center justify-between gap-4">
        <Wordmark />
        <nav className="flex shrink-0 items-center gap-1 text-sm whitespace-nowrap">
          <Link href="/connect" className={NAV_LINK}>
            Connect
          </Link>
          <Link href="/api/docs" className={`hidden sm:block ${NAV_LINK}`}>
            API
          </Link>
          <Link href="/login" className={NAV_LINK}>
            Log in
          </Link>
        </nav>
      </header>

      <section className="grid items-center gap-10 lg:grid-cols-[1.2fr_1fr]">
        <div className="flex flex-col gap-6">
          <p className="inline-flex items-center gap-2 self-start rounded-full border border-brass-500/40 px-3 py-1 text-xs font-semibold tracking-wide text-brass-300">
            <Sparkles className="size-3.5" aria-hidden />
            Food delivery for the age of AI assistants
          </p>
          <h1 className="font-display text-5xl leading-[1.05] text-brass-shine sm:text-7xl">
            Your wish,
            <br />
            delivered.
          </h1>
          <p className="max-w-xl text-lg text-smoke-300">
            “Something spicy under ₹300 that arrives in 30 minutes, no peanuts, I&apos;m vegetarian.” Say it to Genie,
            or to Claude, Cursor or any assistant that speaks MCP. Twiggy finds it, keeps you safe, and orders only when
            you say yes.
          </p>
          <HeroActions />
        </div>
        <div className="relative mx-auto grid place-items-center">
          <div aria-hidden className="absolute size-72 rounded-full bg-saffron-500/15 blur-3xl sm:size-96" />
          <Lamp
            className="animate-float relative h-64 w-72 sm:h-80 sm:w-96"
            smoke
            title="A brass oil lamp with a lit flame"
          />
          {/* What the lamp grants: the wishes, already plated. */}
          {WISHES.map(({ dish, at, size, delay }) => (
            <span
              key={dish}
              aria-hidden
              className={`animate-float absolute ${at}`}
              style={{ animationDelay: delay, animationDuration: "7s" }}
            >
              <Plate dish={dish} className={size} />
            </span>
          ))}
        </div>
      </section>

      <Spread />

      <GuestEntrance />

      <section aria-labelledby="pieces-title" className="flex flex-col gap-6">
        <div>
          <h2 id="pieces-title" className="font-display text-3xl text-smoke-50">
            One kitchen, three doors
          </h2>
          <p className="mt-1 text-smoke-400">Every door leads to the same rules, written once, in code.</p>
        </div>
        <ul className="grid gap-4 md:grid-cols-3">
          {PIECES.map(({ icon: Icon, title, body, href, link }) => (
            <li key={title} className="panel flex flex-col gap-3 rounded-3xl p-6">
              <span className="grid size-11 place-items-center rounded-2xl bg-brass-400/12 text-brass-300">
                <Icon className="size-5" aria-hidden />
              </span>
              <h3 className="text-lg font-semibold text-smoke-50">{title}</h3>
              <p className="flex-1 text-sm leading-relaxed text-smoke-400">{body}</p>
              <Link href={href} className="text-sm font-semibold text-brass-300 hover:underline">
                {link} →
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="promises-title" className="flex flex-col gap-6">
        <div>
          <h2 id="promises-title" className="flex items-center gap-3 font-display text-3xl text-smoke-50">
            <ShieldCheck className="size-7 text-mint-400" aria-hidden />
            Promises kept by code, not by a prompt
          </h2>
          <p className="mt-1 text-smoke-400">
            A language model can be talked into things. These four cannot be talked around, because no model decides
            them.
          </p>
        </div>
        <ul className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
          {PROMISES.map(([title, body]) => (
            <li key={title} className="border-l-2 border-brass-500/50 pl-4">
              <h3 className="font-semibold text-smoke-50">{title}</h3>
              <p className="mt-1 text-sm text-smoke-400">{body}</p>
            </li>
          ))}
        </ul>
      </section>

      <footer className="mt-auto flex flex-col gap-4 pb-4">
        <Ornament />
        <p className="flex flex-wrap items-center justify-between gap-3 text-xs text-smoke-600">
          <span>Twiggy Genie. Built for India AI Open, Round 2. Twiggy is a fictional food delivery app.</span>
          <span className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <a
              href="https://github.com/aasim-maverick/twiggy-genie"
              className="inline-flex items-center gap-1.5 hover:text-smoke-300"
            >
              <CodeXml className="size-3.5" aria-hidden />
              Source and architecture
            </a>
            <Link href="/api/docs" className="inline-flex items-center gap-1.5 hover:text-smoke-300">
              <BookOpen className="size-3.5" aria-hidden />
              API reference
            </Link>
          </span>
        </p>
      </footer>
    </main>
  );
}
