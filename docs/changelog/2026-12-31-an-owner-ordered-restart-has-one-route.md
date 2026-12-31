# An Owner-Ordered Engine Restart Has One Audited Route (December 31, 2026)

## What Broke

On December 30 at 21:25 Chicago the owner ordered "emergency hard reset now" (`docs/changelog/2026-12-30-nightly-35k-restart-loop.md`). The only way to carry it out was a hand `docker restart -t 30 club-arena-engine` over SSH. It held no engine lock, looked at no release or cycle, stopped the engine ten seconds before its own shutdown deadline, proved nothing afterwards and left its only record in a side file on the host.

## Why It Was The Only Way

The release route replaces the engine with a certified candidate inside a break. Nothing restarted the release already sealed. The crash drill (`engine-drill.yml`) kills the process, but only inside a scheduled break and as a rehearsal.

## Change

- `.github/workflows/engine-owner-restart.yml`: dispatched on main with the serving SHA, the owner's words, who ordered and when, and why. It stages the host script from protected main, observes it and posts the outcome on issue #11599 with the job token.
- `server/scripts/engine-owner-restart.sh`: the seal must name the ordered release and the container must be that image; refuses during a release, a pending cutover and a maintenance break, and, for an engine that answers, from 7.5 minutes before a cycle to the end of its break (the restart could not prove itself before the engine's own last-hand drain). The clock alone refuses nothing else: the first draft held every order from 30 minutes before a cycle to 10 minutes after, 40 of every 180 minutes, which left an emergency in that window with no route at all; takes the engine lock; stops and starts the same container (45 second grace for an engine that answers, 10 seconds for one that does not); proves a new instance, the database leader and hands dealt; falls back only to the forced desired-runtime restore; writes the order and the outcome to `engine-release-audit.jsonl`.
- `docs/runbooks/owner-ordered-engine-restart.md`.

## What Stops It Returning

`tests/an-owner-ordered-restart-has-one-audited-route.law.test.ts` and its harness `tests/operations/engine-owner-restart.py` (the real script on a stubbed host). `tests/engine-release-seal.law.test.ts` now also holds every host route other than the release to bringing back only the sealed image.

## Not Verified Live

The route has never run against the serving engine: a rehearsal is itself an engine restart and needs the owner's order. The first real order is the live proof.
