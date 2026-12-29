/** Step 54 phase 5: an offline dispense as the PC sends it, and its check. No database here. */
/** As the PC sends it (src/lib/offline/store.ts, DispensePayload). */
export type OfflineDispenseInput = {
  id: string;
  deviceId: string;
  prescriptionId: string;
  patientId: string | null;
  patientName: string;
  dispensedAt: string;
  lines: { drugId: string; name: string; quantity: number }[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request, checked. A malformed one is a bug on the PC: refused, and listed as stuck. */
export function parseOfflineDispense(body: Record<string, unknown>): OfflineDispenseInput | null {
  const lines = Array.isArray(body.lines) ? body.lines : [];
  const clean = lines
    .map((l) => l as { drugId?: unknown; name?: unknown; quantity?: unknown })
    .filter((l) => typeof l.drugId === "string" && UUID.test(l.drugId) && Number.isSafeInteger(l.quantity) && (l.quantity as number) > 0 && (l.quantity as number) <= 100_000)
    .map((l) => ({ drugId: l.drugId as string, name: String(l.name ?? "").slice(0, 200) || "Unnamed drug", quantity: l.quantity as number }));
  const at = new Date(String(body.dispensedAt ?? ""));
  if (typeof body.id !== "string" || !UUID.test(body.id)) return null;
  if (typeof body.prescriptionId !== "string" || !UUID.test(body.prescriptionId)) return null;
  if (clean.length === 0 || clean.length !== lines.length || Number.isNaN(at.getTime())) return null;
  return {
    id: body.id,
    deviceId: String(body.deviceId ?? "").slice(0, 80) || "unknown",
    prescriptionId: body.prescriptionId,
    patientId: typeof body.patientId === "string" && UUID.test(body.patientId) ? body.patientId : null,
    patientName: String(body.patientName ?? "").slice(0, 200) || "Unknown patient",
    dispensedAt: at.toISOString(),
    lines: clean,
  };
}
