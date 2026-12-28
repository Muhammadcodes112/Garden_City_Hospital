"use client";

import { useEffect, useState } from "react";
import { pageTitleForPath } from "@/lib/routes";
import { savedPages } from "@/lib/offline/page-cache";

/** Step 54: on the offline fallback page, the pages this PC can still open. */
export function SavedPages() {
  const [pages, setPages] = useState<string[] | null>(null);
  useEffect(() => {
    savedPages().then(setPages, () => setPages([]));
  }, []);

  if (pages === null) return null;
  if (pages.length === 0) {
    return <p className="mt-6 text-[13px] text-[#767E7A]">Nothing has been saved on this PC yet. Open the app once with the internet on.</p>;
  }
  return (
    <div className="mt-6 w-full max-w-sm text-left">
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">Saved on this PC</p>
      <ul className="divide-y divide-[#EEF0EF] overflow-hidden rounded-[10px] border border-[#E3E6E4] bg-card dark:divide-border dark:border-border">
        {pages.map((p) => (
          <li key={p}>
            {/* A full page load: the service worker answers it from this PC. */}
            <a href={p} className="flex h-[44px] items-center px-3 text-[13px] font-medium text-[#141917] hover:bg-[#F7F8F7] dark:text-foreground dark:hover:bg-muted/40">
              {pageTitleForPath(p)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
