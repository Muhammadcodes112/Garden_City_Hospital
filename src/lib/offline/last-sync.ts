/** Step 57: where this PC keeps when it last sent work (Settings → Devices shows it). */
export const LAST_SYNC_KEY = "gch-last-sync";

export function noteSynced(at = new Date()): void {
  try {
    localStorage.setItem(LAST_SYNC_KEY, at.toISOString());
  } catch {
    // Private mode or storage full: Settings just won't show it.
  }
}
