import type { Metadata } from "next";
import { Suspense } from "react";
import { SignupScreen } from "@/web/auth/AuthScreens";
import { LampLoader } from "@/web/ui/kit";

export const metadata: Metadata = { title: "Create an account" };

export default function SignupPage() {
  return (
    <Suspense fallback={<LampLoader />}>
      <SignupScreen />
    </Suspense>
  );
}
