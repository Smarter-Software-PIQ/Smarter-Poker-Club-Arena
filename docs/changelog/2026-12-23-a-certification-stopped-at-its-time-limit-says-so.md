# A certification stopped at its time limit says so (2026-12-23)

Alert row 462494. Backup run 50983343574 certified af01ae126212 for 84 minutes
until the job's 85-minute limit stopped it.

**What was wrong.** The certify step prints its log only after the session on
the Backup host ends. The limit stopped the step first, so the log was lost.
The verdict step then had no result to read and used its default sentence,
"this run failed before certifying (provider, dispatch proof or checkout)".
That was false, and it hid where the time went.

**What changed.** When the certify step itself was cancelled with no result,
the verdict step prints the log it had and publishes `error` with the last
stage reached. It is still `error`: it never refuses the build and never
replaces an earlier success. The existing notice carries the sentence into the
alert store, so a recurrence arrives there with its last stage named.

**Not changed.** Why a certification can take that long. Run 51256224468 kept
its log: one extra rehearsal and the waits around the engine's own break took
it to 83 minutes. Those waits are up to 30 minutes each and are not counted
against the job limit.

Law: `tests/a-certification-stopped-at-its-time-limit-says-so.law.test.ts`.
