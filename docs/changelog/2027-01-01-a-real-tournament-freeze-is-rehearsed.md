# A Real Tournament Freeze Is Rehearsed (January 1, 2027)

Until today nobody had shown one whole freeze: a tournament truly stops, is noticed, recovers by itself, finishes, pays exactly and tells the owner once. The rehearsal (`docs/runbooks/freeze-rehearsal.md`) plays one in CI on production's schema with the engine of the tree.

Its first runs, on the engine serving that day, were red and found these:

- A knockout whose row is locked was never noticed by the engine. Fixed in #15768 (`2027-01-01-every-waiting-knockout-counts-from-its-own-start.md`).
- A table with no dealer, and a table retrying a step that never gets through, were in no number. Fixed in #15781 (`2027-01-01-a-table-with-no-dealer-is-counted-as-stopped.md`).
- One frozen event sent the owner two messages. Fixed in #15778 (`2027-01-01-one-frozen-event-is-one-message.md`).
- One hand that cannot be saved can stop every table of its event for about two minutes, and the message about it cannot always name the table. Still open.

`freeze-rehearsal.yml` runs the four cases on every pull request that changes the engine files behind this.
