# The extra rehearsal stops the engine inside a break (2026-12-23)

When a rehearsal swap passes but its test player's seat has left, certification rehearses that direction once more. To
start over, it sent SIGTERM to an engine that was still dealing. The engine missed its 40 second shutdown deadline and
wrote a fatal `shutdown_deadline` row. In the forward direction that engine is the candidate, so
`check_engine_lifecycle_logs` refused the build with `lifecycle_fatal_events:1`.

Run 51256224468 refused `7feb7325b919` this way after both directions had passed. Of the refused runs whose logs were
read, all three with an extra forward rehearsal carry `lifecycle_fatal_events:1` (also 50733889950 and 50563381566).

The extra attempt now asks for a break and waits for every hand to park before it stops the engine, as production and
`trial_swap` do. If the break is refused or never parks, it stops the engine as before and the lifecycle check decides.
The check is unchanged.

Not run on the Backup host. Tests: `tests/a-rehearsal-never-meets-the-engines-own-routine-break.law.test.ts`; three cases
fail on the old script.
