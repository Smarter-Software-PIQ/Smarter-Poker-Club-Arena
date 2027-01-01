# Club Data: Where Sessions End (2027-01-01)

Client only. Reads `ca_club_dropoff_report(p_club_id, p_days)` (its own
migration, from the database lane); nothing is sent, saved or scheduled.

## What it does

A new #SmarterDesign section on the Club Data page, above Game Reports:
**Where Sessions End**, with the note "Last 24 Hours". Two readouts (Sessions,
and Pages Seen, the visits counted across the listed pages) and a ledger row
per page with Visits, Ended Here and Share (to one decimal). Eight rows, and
one key opens the rest.

- Page history is kept for 24 hours per member, so this is a 24 hour report:
  it asks the reader for one day and has no window switch.
- It is asked only in the whole-club view, and the database answers it to the
  club's owner of record alone. The section prints nothing unless the answer
  holds sessions or pages, so a co-owner, an admin, a club that hides
  locations, a failed read and a database without the reader yet all leave
  the page as it was.

## Where

- `src/lib/clubDropoffReport.ts`: the one read and its parser (the database
  lane's file). `src/lib/clubDropoffView.ts`: the section's rules.
- `src/components/club/ClubDropoffCase.tsx` + `.css`: `arena-case`,
  `arena-section-title`, `arena-meter`, `arena-ledger-row`, `arena-switch`;
  every rule scoped under `.arena-workspace`.
- `src/pages/club/ClubDataSimplePage.tsx`: one line mounts it.
- The render harness gains Club Data fixtures (`fn_ca_club_data_scope`,
  `ca_club_data_screen`), so the `data` route renders there.

## Tests

`tests/unit/clubDropoffReport.test.ts`, `tests/unit/clubDropoffCase.test.tsx`.
