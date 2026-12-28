import type { Metadata } from "next";
import Image from "next/image";
import { publicRoute } from "@/lib/authz";
import { HOSPITAL_NAME } from "@/lib/brand";
import { SavedPages } from "@/components/offline/saved-pages";

export const metadata: Metadata = { title: "Offline | Garden City Specialist Hospital" };
export const dynamic = "force-static";

/**
 * Step 54: what the service worker shows when this PC has no internet and the
 * page asked for was never opened here. Precached at install; holds no data.
 */
export default function OfflinePage() {
  publicRoute("the offline fallback: static, no data");
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-4 text-center">
      <Image src="/brand/logo-mark.svg" alt={HOSPITAL_NAME} width={56} height={56} className="mb-5 rounded" />
      <h1 className="text-xl font-semibold text-[#141917] dark:text-foreground">No internet, and this page isn&apos;t saved on this PC</h1>
      <p className="mt-2 max-w-md text-[13px] text-[#4A524E] dark:text-muted-foreground">
        Pages opened on this PC while online still work. Work you save now stays on this PC and goes online when the connection returns.
      </p>
      <SavedPages />
    </div>
  );
}
