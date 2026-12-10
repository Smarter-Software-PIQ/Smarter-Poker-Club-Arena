# The Readiness Note Asks Whether An Engine Change Is Owed (2026-12-10)

## What Was Seen

Engine instance `1-459e1022` (release `bc3357af7c9a`) served from the 10:00 CST seal on December 9 to the 01:00 CST seal on December 10, about fifteen hours. The 13:00, 16:00, 19:00 and 22:00 CST cycles each posted `KEEP-SERVING ... Reason: current` on issue #11599. The 19:00 and 22:00 readiness notes before them said `READY 8a61a5fc0c9d` and `READY 4d09606695f8`, which read as certified releases that then failed to cut over.

## What Was True

No cycle failed. The only engine-runtime commit between the two seals was `a12559230` (#13015), merged at 23:42 CST. `git diff bc3357af..4d0960669 -- server` is empty. Stage offers a release only when the engine runtime (`server/**` without tests, sim, qualification and standby) differs from what production serves, and `phase1Status` is `off`, so a scheduled cycle never restarts the same image. Each cycle kept serving correctly, and the 01:00 cycle sealed `a12559230` at 01:04 CST (receiver 48487981285, `/health` instance `1-46680c67`).

The defect was the note: `scripts/release/three-hourly-readiness.py` said READY for any certified commit, whether or not it carried an engine change.

## The Fix

- `three-hourly-readiness.py` reads `git diff --name-only <serving> <main> -- ENGINE_RUNTIME_PATHSPEC`, Stage's own pathspec, and returns `NO_CANDIDATE` with "no engine change owed" when it is empty. An unreadable diff is still UNKNOWN.
- Stage's readiness note prints `NO CHANGE: protected main carries no engine change past the serving engine <sha>` for that case.
- `tests/readiness-asks-whether-an-engine-change-is-owed.law.test.ts` pins the two pathspecs equal and the note branch; `tests/operations/three-hourly-readiness.test.py` covers the verdict.

This is a release-control change (`stage-engine-release.yml`), so it merges only in a post-seal merge slot.
