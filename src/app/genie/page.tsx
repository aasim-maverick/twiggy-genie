import type { Metadata } from "next";
import { Suspense } from "react";
import { GenieApp } from "@/web/genie/GenieApp";
import { LampLoader } from "@/web/ui/kit";

export const metadata: Metadata = { title: "Genie" };

export default function GeniePage() {
  // The app reads ?c=<conversation> from the URL in the browser: hence the boundary.
  return (
    <Suspense fallback={<LampLoader />}>
      <GenieApp />
    </Suspense>
  );
}
