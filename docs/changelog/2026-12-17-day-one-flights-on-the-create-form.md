# Day 1 Flights On The Create Form

**What this adds.** Behind `tournament.multi_day.multi_flight` (readiness `planned`, so
hidden in production), the Multi-Day Tournament section of the create form offers a
"Day 1 Flights" switch. On, it shows the Flight Schedule (flights 1A, 1B, ... with one
common end level and their own starts, then Day 2 and later days), built from the Day
Schedule's own classes so the form keeps one schedule look. Submitting sends the flight
plan through the same atomic create-plus-seal request (`buildFlightPlan` in
`src/utils/multiFlightSchedule.ts`); the database routes it to the flight seal and checks
every rule again. An add-on event is refused before submit (flights cannot offer one).
Registration refusals that only a flight event gives read as Title Case sentences
(`registerReasonText`).

**Tests.** `tests/unit/multiFlightSchedule.test.ts`, `tests/components/FlightScheduleEditor.test.tsx`;
every existing create-form, multi-day and registration test (37 files) passes.

**Not built.** Lobby and details flight views (the stage view prints a flight as a day;
it needs a flight-aware read in the database), the operator flight cancel (no refund
door yet), the Table Config page's create path, and a browser spec.
