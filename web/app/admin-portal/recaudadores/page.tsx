import type { Metadata } from "next";
import { Suspense } from "react";
import { CollectorsAdminView } from "@/components/admin/views/CollectorsAdminView";

export const metadata: Metadata = { title: "Neo Recaudadores" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <CollectorsAdminView />
    </Suspense>
  );
}
