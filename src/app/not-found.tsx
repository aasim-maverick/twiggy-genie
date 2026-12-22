import Link from "next/link";
import { Lamp } from "@/web/brand/Lamp";
import { buttonClass } from "@/web/ui/button-class";

export default function NotFound() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-5 p-8 text-center">
      <Lamp className="h-28 w-32 opacity-80" />
      <h1 className="font-display text-4xl text-brass-shine">Yeh rasta kahin nahi jaata</h1>
      <p className="max-w-sm text-smoke-400">This page does not exist. Even a genie cannot conjure it.</p>
      <Link href="/" className={buttonClass("primary", "lg")}>
        Back to the lamp
      </Link>
    </main>
  );
}
