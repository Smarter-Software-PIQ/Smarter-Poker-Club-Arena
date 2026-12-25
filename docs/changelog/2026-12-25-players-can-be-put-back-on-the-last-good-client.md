# 2026-12-25: Players can be put back on the last good client

## Why

On December 24 a client whose terms the database refused locked players out for 3 h 48 min. The only way out was forward: the publisher accepts nothing but current main and refuses a release older than the one served, so players waited for a fix to be written, reviewed, merged, built and tested.

## What changed

- `bash scripts/release/undo-client.sh --by "<who>" --reason "<why>"` asks the one publisher to serve again a release the origin still holds. There is still exactly one publisher and one production lock.
- Before the change, the live database is asked about that exact release: its own terms revision, and that no function or table its files call was taken away since it was built. A refused release is passed over; if none is accepted, nothing changes.
- Who and why are recorded as the critical alert `ClubArenaClientUndone`, before the change. While it is open, `hold-publish-while-entry-is-failing.mjs` holds every publication that does not name its fix, so the next unrelated merge cannot bring the bad client back.
- `--rehearse` does everything except the change and the hold.
- Runbook: `docs/runbooks/players-locked-out.md`.

## What stops it coming back

`tests/players-can-be-put-back-on-the-last-good-client.law.test.ts` replays December 24 through the choice, runs the real origin script on a copy of the origin's layout, and proves a tampered release, a missing runtime file, a moved pointer and a rehearsal all leave players where they were.
