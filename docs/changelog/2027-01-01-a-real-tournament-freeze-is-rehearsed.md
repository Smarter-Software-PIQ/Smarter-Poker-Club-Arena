# A Real Tournament Freeze Is Rehearsed (January 1, 2027)

Until today nobody had shown one whole freeze: a tournament truly stops, is noticed, recovers by itself, finishes, pays exactly and tells the owner once. The rehearsal (`docs/runbooks/freeze-rehearsal.md`) plays one in CI on production's schema with the engine of the tree.

Its first runs, on the engine serving that day, were red and found these:

- A knockout whose row is locked was never noticed by the engine. Fixed in #15768 (`2027-01-01-every-waiting-knockout-counts-from-its-own-start.md`).
- A table with no dealer, and a table retrying a step that never gets through, were in no number. Fixed in #15787 (`2027-01-01-a-table-with-no-dealer-is-counted-as-stopped.md`).
- One frozen event sent the owner two messages. Fixed in #15778 (`2027-01-01-one-frozen-event-is-one-message.md`).
- One hand that cannot be saved stopped every table of its event for about two minutes (118 seconds measured). Fixed in #15787 (`2027-01-01-one-hand-that-cannot-be-saved-waits-at-its-own-table.md`): the others now pause 6 seconds at most. Its message named no table. Fixed in #15789 (`2027-01-01-a-stuck-hand-names-its-table.md`).
- That last fix held the restart gate of a maintenance break shut for 24 seconds, and a release allows 15. Fixed in #15809 (`2027-01-01-a-waiting-save-lets-go-before-a-scheduled-break.md`).

The break is rehearsed with the session that can really hold a row that long, a direct `postgres` one. Production's `fn_ca_writer_lock_sentinel` has ended those since December 23. In the rehearsal it ended them after 16 and 19 seconds and the break ended at 4:05:00, so nothing was added for them.

`freeze-rehearsal.yml` runs its five cases on every pull request that changes the engine files behind this.
