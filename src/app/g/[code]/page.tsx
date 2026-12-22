import type { Metadata } from "next";
import { Suspense } from "react";
import { GroupScreen } from "@/web/group/GroupScreen";
import { LampLoader } from "@/web/ui/kit";

export const metadata: Metadata = { title: "Group order" };

/** A group order's share link. The code in the address is read in the browser: hence the boundary. */
export default function GroupPage() {
  return (
    <Suspense fallback={<LampLoader label="Finding your friends…" />}>
      <GroupScreen />
    </Suspense>
  );
}
