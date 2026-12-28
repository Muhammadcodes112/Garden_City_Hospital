"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { SerwistProvider } from "@serwist/turbopack/react";
import { startConnectivity, whenOnline } from "@/lib/offline/connectivity";
import { warmPages } from "@/lib/offline/page-cache";

/**
 * Step 54: staff pages only. Registers the service worker (src/sw/sw.ts),
 * starts the connection check, and while online keeps this user's sidebar
 * pages saved on the PC so they open with no internet.
 *
 * Serwist's reloadOnOnline is off (it would reload a form mid-typing) and so is
 * cacheOnNavigation (it re-fetches every page visited, and fetching /…/new
 * creates a draft): src/lib/offline/page-cache.ts decides what is saved.
 * Off in development: test offline with `next build && next start`.
 */
export function OfflineProvider({ hrefs, children }: { hrefs: string[]; children: React.ReactNode }) {
  const pathname = usePathname();
  const key = hrefs.join(" ");

  useEffect(() => {
    startConnectivity();
    // At app open (if online) and each time the connection returns.
    return whenOnline(() => void warmPages(key.split(" ")));
  }, [key]);

  // A sidebar page opened by an in-app link was never loaded as a whole page: save it too.
  useEffect(() => {
    if (key.split(" ").includes(pathname)) void warmPages([pathname]);
  }, [pathname, key]);

  return (
    <SerwistProvider swUrl="/serwist/sw.js" disable={process.env.NODE_ENV !== "production"} reloadOnOnline={false} cacheOnNavigation={false}>
      {children}
    </SerwistProvider>
  );
}
