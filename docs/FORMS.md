# Prescription and medical report (Step 62)

Both forms fit a 1440×900 screen, and a 1280×800 one, complete, with no page scroll. The printed layouts are unchanged: what is new on screen prints inside the boxes the paper already has.

## Both forms

- **Patient strip** (46px): avatar, name, number · age · sex in mono, the cover, and on the right the allergy state, always: red "Allergic to …", grey "No known allergies", amber "Allergies not asked" (a prompt to go and ask). With no internet the allergies on file can't be read: amber "Allergies: no internet to check". A patient not registered can be typed in (name, age, sex); they have no allergies on file, so "not asked".
- Fields are 34px with the label in the placeholder. A date's label sits inside its box; Tab leaves a date in one press.
- **Pinned action bar**: on the left the state in words (what is still missing, or "2 medicines · allergy check passed", "All required sections filled"); on the right Preview · Save draft · the primary, F9. The primary is grey until the required fields are there. Preview opens the printed layout.
- **Signing** uses the signature saved on the doctor's account; with none saved, Sign asks for one once. Prescriber / Seen by is the signed-in doctor unless changed. A signed form stays locked; one started on this PC opens its online record after sending.
- Autosave is unchanged (docs/OFFLINE.md): "Saved on this PC", "Syncing…", "Saved online ✓" in the app bar.

## Prescription

Diagnosis / indication · date, then **Medicines** as a table (# · Drug · Dose · Frequency · Route · Days · Qty), then one line of notes for the pharmacy. Primary: **Sign & send to pharmacy**.

- Inputs are borderless until hovered or focused. There is always one empty row at the end. Tab moves across the row and onto the next; Enter goes to the empty row (a new medicine).
- **Drug** searches the formulary. The top match is highlighted (a name starting with the first word typed comes first); Enter or Tab takes it, Esc keeps what was typed (prescribed as written).
- **Frequency**: OD, BD, TDS, QDS, PRN, Nocte, Stat. **Route**: Oral, IM, IV, SC, Topical, PR, Inhaled. A value written before Step 62 that isn't one of these is kept and shown as written. **Days** 5 is stored as "5 days", as the paper always showed it.
- **Quantity** is suggested, never imposed: grey in the box until the doctor presses Enter on it or types their own; an unaccepted suggestion is not printed. Only for a tablet or capsule chosen from the formulary whose dose is a count ("1", "2 tabs", "½") or is the strength itself: dose × doses a day × days (Stat: the dose once). Never for syrups, injections, PRN, a dose in mg that isn't the strength, or a drug typed by hand (its form isn't known).
- **The allergy block** (`src/lib/allergy-check.ts`): each recorded allergy is read as a drug class when it names one (penicillins, cephalosporins, sulfonamides, NSAIDs, quinolones, macrolides, opioids), otherwise matched by name. A matching drug is marked red; Sign & send asks for the doctor's reason (at least a few words) before it goes. The reason is kept with the prescription and logged (`prescription.allergy_override`). The server checks again on completion, so a prescription completed offline is refused at sync without a reason.
- On paper the note for the pharmacy prints in the Clinical Notes box, after the diagnosis; the pharmacy's list shows it too. The pharmacist's name and signature are left for dispensing, as they usually were.
- The medication chart (doses given) shows under a signed prescription.

## Medical report

Report type (Consultation report · Discharge summary · Referral letter · Fitness note) · date · seen by; then six sections in two columns: Presenting complaint\*, History, Examination findings, Investigations, Diagnosis\*, Treatment and plan\* (\* required to complete); then follow-up instructions · review date. Primary: **Sign & complete**; Print opens the printed report (once it is online).

- The type sets the title printed in the same place (CONSULTATION REPORT, …). A report made before Step 62 keeps its own title.
- A discharge summary also shows the admitted and discharged dates; a referral letter shows who it is addressed to. Both print where they always have.
- Sections grow as they fill (from 74px) and can be dragged taller.
- On paper: History prints under "Presenting Complaint / History" after the complaint ("History: …"); the follow-up and review date print under Recommendations. Current Condition / Prognosis is no longer on screen but still prints on older reports that have it. Designation ("Medical Officer") and a stamp already on a report still print; neither is on the compact form.
