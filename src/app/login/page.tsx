import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginScreen } from "@/web/auth/AuthScreens";
import { LampLoader } from "@/web/ui/kit";

export const metadata: Metadata = { title: "Log in" };

export default function LoginPage() {
  // The screen reads ?next= from the URL, which only exists in the browser: hence the boundary.
  return (
    <Suspense fallback={<LampLoader />}>
      <LoginScreen />
    </Suspense>
  );
}
