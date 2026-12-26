"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { formatLagosTime, SlotInfo } from "@/lib/appointments/types";

interface PatientAppointment {
  id: string;
  patientName: string;
  patientPhone: string;
  patientEmail?: string | null;
  doctorId: string;
  doctorName: string;
  specialty: string;
  startsAt: string;
  endsAt: string;
  status: "booked" | "arrived" | "in_consultation" | "completed" | "cancelled" | "no_show";
  reason?: string | null;
  createdAt: string;
}

export function PatientAppointmentsView() {
  const [appointments, setAppointments] = useState<PatientAppointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Cancel modal state
  const [cancelModalAppointment, setCancelModalAppointment] = useState<PatientAppointment | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Reschedule modal state
  const [rescheduleModalAppointment, setRescheduleModalAppointment] = useState<PatientAppointment | null>(null);
  const [rescheduleSlots, setRescheduleSlots] = useState<SlotInfo[]>([]);
  const [loadingRescheduleSlots, setLoadingRescheduleSlots] = useState(false);
  const [selectedRescheduleSlot, setSelectedRescheduleSlot] = useState<SlotInfo | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduling, setRescheduling] = useState(false);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);

  async function loadAppointments() {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch("/api/patient/appointments");
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load appointments");
      }
      setAppointments(data.appointments || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAppointments();
  }, []);

  // Cancel Handler
  async function handleConfirmCancel() {
    if (!cancelModalAppointment) return;
    setCancelling(true);
    setCancelError(null);

    try {
      const res = await fetch(`/api/patient/appointments/${cancelModalAppointment.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: cancelReason || "Cancelled by patient via portal" }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to cancel appointment");
      }

      setCancelModalAppointment(null);
      setCancelReason("");
      await loadAppointments();
    } catch (err: any) {
      setCancelError(err.message);
    } finally {
      setCancelling(false);
    }
  }

  // Load available slots for reschedule
  async function loadRescheduleAvailability(doctorId: string, date: string) {
    try {
      setLoadingRescheduleSlots(true);
      setRescheduleError(null);
      const res = await fetch(`/api/appointments/availability?doctorId=${doctorId}&date=${date}`);
      const data = await res.json();
      setRescheduleSlots(data.slots || []);
    } catch (err: any) {
      setRescheduleError(err.message);
    } finally {
      setLoadingRescheduleSlots(false);
    }
  }

  function handleOpenReschedule(app: PatientAppointment) {
    setRescheduleModalAppointment(app);
    setSelectedRescheduleSlot(null);
    setRescheduleError(null);
    // Default to tomorrow
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    setRescheduleDate(tomorrow);
    loadRescheduleAvailability(app.doctorId, tomorrow);
  }

  // Confirm Reschedule Handler
  async function handleConfirmReschedule() {
    if (!rescheduleModalAppointment || !selectedRescheduleSlot) return;
    setRescheduling(true);
    setRescheduleError(null);

    try {
      const res = await fetch(`/api/patient/appointments/${rescheduleModalAppointment.id}/reschedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startsAt: selectedRescheduleSlot.startsAt }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to reschedule appointment");
      }

      setRescheduleModalAppointment(null);
      await loadAppointments();
    } catch (err: any) {
      setRescheduleError(err.message);
    } finally {
      setRescheduling(false);
    }
  }

  // Step 41: the next appointment, any others booked after it, and the past.
  const now = new Date();
  const upcoming = appointments
    .filter((a) => new Date(a.startsAt).getTime() >= now.getTime() && a.status === "booked")
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const past = appointments
    .filter((a) => !upcoming.includes(a))
    .sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  const next = upcoming[0] ?? null;
  const later = upcoming.slice(1);
  const canChange = next ? new Date(next.startsAt).getTime() - now.getTime() >= 2 * 60 * 60 * 1000 : false;

  const PAST_LABEL: Record<PatientAppointment["status"], string> = {
    booked: "Booked",
    arrived: "Arrived",
    in_consultation: "In consultation",
    completed: "Attended",
    cancelled: "Cancelled",
    no_show: "Missed",
  };
  const longDate = (iso: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
  const shortDate = (iso: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));

  const PANEL = "rounded-[10px] border border-[#E3E6E4] bg-white dark:border-border dark:bg-card";
  const BUTTON =
    "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[#E3E6E4] bg-white px-4 text-[13px] font-medium text-[#141917] hover:bg-[#F7F8F7] disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB] dark:border-border dark:bg-card dark:text-foreground";
  const PRIMARY = "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[#086639] px-4 text-[13px] font-semibold text-white hover:bg-[#053B22]";
  const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-[#767E7A]";

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-[20px] font-bold tracking-tight text-[#141917] dark:text-foreground">My appointments</h1>

      {loading ? (
        <div className={`${PANEL} h-[220px] animate-pulse bg-muted/40`} />
      ) : error ? (
        <p className={`${PANEL} px-4 py-3 text-[13px] text-[#B12121]`}>{error}</p>
      ) : (
        <>
          <section className={`${PANEL} p-[18px]`} aria-label="Next appointment">
            {next ? (
              <>
                <p className={LABEL}>Next appointment</p>
                <p className="mt-1 text-[28px] font-semibold leading-tight tracking-tight text-[#141917] dark:text-foreground">{longDate(next.startsAt)}</p>
                <p className="mt-0.5 text-[15px] text-[#141917] dark:text-foreground">
                  <span className="font-mono">{formatLagosTime(new Date(next.startsAt))}</span> · {next.doctorName}
                </p>
                <p className="mt-2 text-[13px] text-[#4A524E] dark:text-muted-foreground">
                  {next.specialty} clinic
                  <br />
                  Garden City Specialist Hospital, Kaduna
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Link href="/book" className={PRIMARY}>
                    Book another
                  </Link>
                  <button type="button" className={BUTTON} disabled={!canChange} onClick={() => handleOpenReschedule(next)}>
                    Reschedule
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={!canChange}
                    onClick={() => {
                      setCancelModalAppointment(next);
                      setCancelReason("");
                      setCancelError(null);
                    }}
                  >
                    Cancel
                  </button>
                  {!canChange ? <span className="text-[12px] text-[#4A524E]">It is less than two hours away, so it can no longer be changed here.</span> : null}
                </div>
              </>
            ) : (
              <>
                <p className="text-[15px] text-[#141917] dark:text-foreground">You have no appointment booked.</p>
                <div className="mt-3">
                  <Link href="/book" className={PRIMARY}>
                    Book an appointment
                  </Link>
                </div>
              </>
            )}
          </section>

          {later.length > 0 ? (
            <section className={`${PANEL} overflow-hidden`}>
              <h2 className="flex h-11 items-center border-b border-[#EEF0EF] px-[14px] text-[14px] font-semibold">Also booked</h2>
              <table className="w-full table-fixed text-left text-[13px]">
                <tbody className="divide-y divide-[#EEF0EF]">
                  {later.map((a) => (
                    <tr key={a.id} className="h-11">
                      <td className="w-[180px] whitespace-nowrap px-[14px] font-mono text-[12px]">
                        {shortDate(a.startsAt)} {formatLagosTime(new Date(a.startsAt))}
                      </td>
                      <td className="truncate whitespace-nowrap px-[9px]">{a.doctorName}</td>
                      <td className="truncate whitespace-nowrap px-[9px] pr-[14px] text-[#4A524E]">{a.specialty}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}

          <section className={`${PANEL} overflow-hidden`}>
            <h2 className="flex h-11 items-center border-b border-[#EEF0EF] px-[14px] text-[14px] font-semibold">Past appointments</h2>
            {past.length === 0 ? (
              <p className="px-[14px] py-3 text-[13px] text-[#4A524E]">You have no past appointments.</p>
            ) : (
              <table className="w-full table-fixed text-left text-[13px]">
                <tbody className="divide-y divide-[#EEF0EF]">
                  {past.map((a) => (
                    <tr key={a.id} className="h-11">
                      <td className="w-[180px] whitespace-nowrap px-[14px] font-mono text-[12px]">
                        {shortDate(a.startsAt)} {formatLagosTime(new Date(a.startsAt))}
                      </td>
                      <td className="truncate whitespace-nowrap px-[9px]">{a.doctorName}</td>
                      <td className="truncate whitespace-nowrap px-[9px] text-[#4A524E]">{a.specialty}</td>
                      <td className="w-[120px] px-[9px] pr-[14px] text-right">
                        <span
                          className={`inline-flex whitespace-nowrap rounded border px-1.5 py-px text-[10.5px] font-semibold leading-4 ${
                            a.status === "completed" ? "border-[#086639]/30 bg-[#086639]/[.07] text-[#086639]" : "border-[#E3E6E4] bg-[#F7F8F7] text-[#4A524E]"
                          }`}
                        >
                          {PAST_LABEL[a.status]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      <p className="text-[13px] text-[#4A524E] dark:text-muted-foreground">
        Booking an appointment is all this account can do. Your medical records are kept by the hospital and are not shown here.
      </p>

      {/* Cancel Confirmation Dialog */}
      <Dialog open={Boolean(cancelModalAppointment)} onOpenChange={(open) => !open && setCancelModalAppointment(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-foreground">
              Cancel Appointment?
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <p className="text-muted-foreground">
              Are you sure you want to cancel your consultation with{" "}
              <strong>{cancelModalAppointment?.doctorName}</strong>?
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="cancelReason" className="text-xs font-bold">
                Reason for Cancellation (Optional)
              </Label>
              <Input
                id="cancelReason"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Schedule clash, feeling better"
                className="text-xs"
              />
            </div>

            {cancelError && (
              <div className="rounded-lg bg-rose-50 text-rose-700 p-2 text-xs font-bold">
                {cancelError}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCancelModalAppointment(null)}
              className="text-xs"
            >
              Keep Appointment
            </Button>
            <Button
              size="sm"
              disabled={cancelling}
              onClick={handleConfirmCancel}
              className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
            >
              {cancelling ? "Cancelling..." : "Confirm Cancellation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reschedule Dialog */}
      <Dialog open={Boolean(rescheduleModalAppointment)} onOpenChange={(open) => !open && setRescheduleModalAppointment(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-foreground">
              Reschedule Appointment
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            <p className="text-muted-foreground">
              Select a new date and available time slot for{" "}
              <strong>{rescheduleModalAppointment?.doctorName}</strong>.
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="reschedDate" className="text-xs font-bold">
                Target Date
              </Label>
              <Input
                id="reschedDate"
                type="date"
                value={rescheduleDate}
                min={new Date().toISOString().split("T")[0]}
                onChange={(e) => {
                  setRescheduleDate(e.target.value);
                  setSelectedRescheduleSlot(null);
                  if (rescheduleModalAppointment) {
                    loadRescheduleAvailability(rescheduleModalAppointment.doctorId, e.target.value);
                  }
                }}
                className="text-xs"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-bold">Available Slots</Label>
              {loadingRescheduleSlots ? (
                <div className="h-20 bg-muted/50 rounded-xl animate-pulse" />
              ) : rescheduleSlots.filter((s) => s.available).length === 0 ? (
                <p className="text-muted-foreground italic">No slots available on this date.</p>
              ) : (
                <div className="grid grid-cols-3 gap-2 max-h-48 overflow-y-auto p-1">
                  {rescheduleSlots.filter((s) => s.available).map((slot) => {
                    const isSelected = selectedRescheduleSlot?.startsAt === slot.startsAt;
                    return (
                      <button
                        key={slot.startsAt}
                        type="button"
                        onClick={() => setSelectedRescheduleSlot(slot)}
                        className={`rounded-lg p-2 text-xs font-bold border transition-all text-center cursor-pointer ${
                          isSelected
                            ? "bg-brand-green text-white border-brand-green"
                            : "bg-card border-border hover:border-brand-green/60 text-foreground"
                        }`}
                      >
                        {slot.time}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {rescheduleError && (
              <div className="rounded-lg bg-rose-50 text-rose-700 p-2 text-xs font-bold">
                {rescheduleError}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRescheduleModalAppointment(null)}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!selectedRescheduleSlot || rescheduling}
              onClick={handleConfirmReschedule}
              className="bg-brand-green hover:bg-brand-green/90 text-white text-xs font-bold"
            >
              {rescheduling ? "Updating..." : "Confirm Reschedule"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
