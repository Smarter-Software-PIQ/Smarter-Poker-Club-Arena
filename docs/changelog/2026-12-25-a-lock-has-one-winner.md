# A lock has one winner

`tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts` failed about one
hosted run in ten from the day it merged: "timed out waiting for ... length ===
3", with two tickets present and nothing printed. At 5:06 PM Chicago on
December 25 it failed the client publish of #14471 (run 51861813460).

**Cause.** Hosted machines run Ubuntu 26.04, whose `mkdir` is the Rust
coreutils 0.10.0 one. When several callers race for one folder it can answer 0
to more than one of them: 23 of 400 tries of four callers, against 0 with GNU
`mkdir`. The push queue's lock was "`mkdir` answered 0". A trace of the failing
sequence on the real 26.04 image shows both pushes winning `mkdir q/mutex`,
both reading an empty counter and both taking ticket 1. The next push then took
ticket 2 and was admitted at once instead of waiting.

**Fix.** The winner is whoever creates a file inside the folder under
noclobber, which is `open(O_EXCL)` in the kernel. The folder stays, so older
checkouts still wait on it. The same change is in
`scripts/reserve-migration-version.sh`, whose lock keeps two agents from
drawing one migration version, and `scripts/agent-workspace.sh`.

**Not affected.** The Mac that agents push from: macOS has its own `mkdir`.

**Correction.** `2026-12-25-a-live-slot-holder-is-never-read-as-dead.md` offered
the start time read by `ps` as a possible cause of this failure. That defect was
real, but it was not this failure's cause.
