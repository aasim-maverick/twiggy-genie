import { Plate } from "../brand/Food";
import { SPREAD } from "../lib/food";

/**
 * The menu, carried past: a slow row of plates under the landing page's hero.
 * It is there to say "this is about food" before a word is read. The list is
 * drawn twice and slid by half its width, so the row never ends; the second
 * copy is hidden from screen readers, and with reduced motion it stands still.
 */
export function Spread() {
  return (
    <section aria-labelledby="spread-title" className="-mt-6 flex flex-col gap-4 sm:-mt-8">
      <p id="spread-title" className="text-center text-[11px] font-semibold tracking-[0.28em] text-smoke-500 uppercase">
        On the menu tonight: 3,000 dishes from 120 kitchens
      </p>
      <div
        className="overflow-hidden py-2"
        style={{ maskImage: "linear-gradient(90deg, transparent, #000 12%, #000 88%, transparent)" }}
      >
        <div className="animate-conveyor flex w-max hover:[animation-play-state:paused]">
          {[false, true].map((copy) => (
            <ul key={String(copy)} aria-hidden={copy || undefined} className="flex shrink-0">
              {SPREAD.map((dish) => (
                <li key={dish} className="flex w-32 shrink-0 flex-col items-center gap-2 px-2 text-center sm:w-36">
                  <Plate dish={dish} className="size-16 sm:size-20" />
                  <span className="font-display text-sm leading-tight text-smoke-300">{dish}</span>
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
    </section>
  );
}
