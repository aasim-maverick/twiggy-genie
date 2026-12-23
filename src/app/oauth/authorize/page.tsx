import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthorizeScreen } from "@/web/connect/AuthorizeScreen";
import { LampLoader } from "@/web/ui/kit";

export const metadata: Metadata = { title: "Allow an assistant", robots: { index: false } };

/**
 * The OAuth authorization endpoint, as a page: an assistant sends the user's
 * browser here with its request in the query string. The screen reads that
 * query in the browser, hence the boundary.
 */
export default function AuthorizePage() {
  return (
    <Suspense fallback={<LampLoader />}>
      <AuthorizeScreen />
    </Suspense>
  );
}
