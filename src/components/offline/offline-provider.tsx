"use client";

import { createContext, useContext, useEffect } from "react";
import { usePathname } from "next/navigation";
import { SerwistProvider } from "@serwist/turbopack/react";
import { startConnectivity, whenOnline } from "@/lib/offline/connectivity";
import { warmPages } from "@/lib/offline/page-cache";
import { startSync } from "@/lib/offline/sync";
import { FORM_ROUTES } from "@/lib/routes";

const FORM_LISTS = Object.values(FORM_ROUTES);

const StaffIdContext = createContext<string | null>(null);

/** Whose work this PC is saving: null outside the staff shell (the patient portal never saves offline). */
export function useStaffId(): string | null {
  return useContext(StaffIdContext);
}

/**
 * Step 54: staff pages only. Registers the service worker (src/sw/sw.ts),
 * starts the connection check, and while online keeps this user's sidebar
 * pages saved on the PC so they open with no internet.
 *
 * Serwist's reloadOnOnline is off (it would reload a form mid-typing) and so is
 * cacheOnNavigation (it re-fetches every page visited, and fetching /…/new
 * creates a draft): src/lib/offline/page-cache.ts decides what is saved.
 * Off in development: test offline with `next build && next start`.
 *
 * Phase 2: also starts the sync queue for this member of staff (src/lib/offline/sync.ts).
 */
export function OfflineProvider({ staffId, hrefs, children }: { staffId: string; hrefs: string[]; children: React.ReactNode }) {
  const pathname = usePathname();
  const key = hrefs.join(" ");

  useEffect(() => {
    startConnectivity();
    // At app open (if online) and each time the connection returns.
    // Each form list's "new form" page too, so a new form can start offline (a role that can't write gets 403, not saved).
    const forms = key.split(" ").filter((h) => FORM_LISTS.includes(h)).map((h) => `${h}/draft`);
    return whenOnline(() => void warmPages([...key.split(" "), ...forms]));
  }, [key]);

  useEffect(() => startSync(staffId), [staffId]);

  // A sidebar page opened by an in-app link was never loaded as a whole page: save it too.
  useEffect(() => {
    if (key.split(" ").includes(pathname)) void warmPages([pathname]);
  }, [pathname, key]);

  return (
    <SerwistProvider swUrl="/serwist/sw.js" disable={process.env.NODE_ENV !== "production"} reloadOnOnline={false} cacheOnNavigation={false}>
      <StaffIdContext.Provider value={staffId}>{children}</StaffIdContext.Provider>
    </SerwistProvider>
  );
}
