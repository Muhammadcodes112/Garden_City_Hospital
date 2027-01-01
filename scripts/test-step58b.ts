/**
 * Step 58b checks: the cashier bar, rebuilt.
 *
 *   npx tsx scripts/test-step58b.ts        static checks (no database)
 *
 *   A  one 52px row: ☰ · Cashier desk · the shift · connection · account, and nothing else
 *   B  the rest behind ☰, in order: Billing desk, Past shifts, Price list, Dashboard,
 *      Patients, Messages (unread count), Close shift, Settings
 *   C  the shift inline at 12.5px (label grey, value white), never truncated; gone below 1100px
 *   D  the drawer closes on Escape without reaching the desk (Escape clears the sale there),
 *      and no desk shortcut fires while it is open
 */
import { readFileSync, existsSync } from "node:fs";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}
const read = (p: string) => readFileSync(p, "utf8");

const layout = read("src/app/(cashier)/layout.tsx");
const header = layout.slice(layout.indexOf("<header"), layout.indexOf("</header>"));
check("A: one 52px row", header.includes("h-[52px]") && !header.includes("h-14"));
check("A: ☰ first, then the title", header.indexOf("<CashierDrawer />") > 0 && header.indexOf(">Cashier desk</p>") > header.indexOf("<CashierDrawer />"));
check("A: the connection pill and the account stay", header.includes("<ConnectionPill") && header.includes("<UserMenu"));
check("A: no hospital name line, logo, Messages, bell or Dashboard in the bar", !/HOSPITAL_NAME|<Image|CashierMessagesLink|NotificationBell|href="\/dashboard"/.test(header));
check("A: the old Messages link component is gone", !existsSync("src/components/cashier/messages-link.tsx"));

const drawer = read("src/components/cashier/cashier-drawer.tsx");
const order = ["actions.billing", '"/cashier/reports"', '"/price-list"', '"/dashboard"', '"/patients"', '"/messages"', "actions.closeShift", '"/settings"'];
const at = order.map((k) => drawer.indexOf(k, drawer.indexOf("<nav")));
check("B: the drawer holds the eight, in the spec's order", at.every((i, n) => i > 0 && (n === 0 || i > at[n - 1]!)), JSON.stringify(at));
check("B: Messages shows its unread count", drawer.includes("unreadTotal > 0"));
check("B: ☰ shows when something is waiting", drawer.includes("const waiting = unreadTotal + unread"));

const desk = read("src/components/cashier/cashier-desk.tsx");
const bar = desk.slice(desk.indexOf("const topBar = ("), desk.indexOf("const payerLabel ="));
check("C: the shift block is hidden below 1100px and never shrinks", bar.includes("hidden shrink-0") && bar.includes("min-[1100px]:flex") && bar.includes("whitespace-nowrap"));
check("C: nothing in it truncates", !bar.includes("truncate") && !bar.includes("min-w-0"));
check("C: 12.5px, labels grey, values white", bar.includes("text-[12.5px]") && bar.includes("text-white/55") && bar.includes("text-white"));
check("C: no stacked labels (ON SHIFT / OPEN SINCE)", !/uppercase|On shift|Open since/.test(bar));
check("C: name · since time │ n receipt(s) │ taken money", bar.includes("· since ") && bar.includes('"receipt" : "receipts"') && bar.includes("taken ") && bar.includes("formatKoboFixed(shift.totalKobo)"));
check("C: Billing desk and Close shift left the bar for the drawer", !/Billing desk|Close shift|Past shifts/.test(bar) && desk.includes("useDeskDrawerActions("));

check("D: Escape closes the drawer and stops there", drawer.includes("onEscapeKeyDown={(e) => e.stopPropagation()}"));
check("D: desk shortcuts wait while a dialog (the drawer) is open", desk.includes(`document.querySelector('[role="dialog"][data-state="open"]')`));

console.log(`Step 58b: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
