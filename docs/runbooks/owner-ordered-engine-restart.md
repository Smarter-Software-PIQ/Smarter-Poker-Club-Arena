# Owner-Ordered Engine Restart (The Same Sealed Release)

Use this only when the owner orders the serving engine restarted now, in his own words. It is not a release: the engine that comes back is the image the seal already names. A missed cutover, a slow table or an agent's own judgment is not an order (CLAUDE.md section 13).

## What Happened Without It

On December 30 2026 at 21:25 Chicago the owner ordered "emergency hard reset now" while the Nightly 35K was stuck in a restart loop (`docs/changelog/2026-12-30-nightly-35k-restart-loop.md`). An agent ran a hand restart over SSH with a 30 second stop. It worked, and it held no engine lock, checked no release or cycle, cut the engine off ten seconds before its own 40 second shutdown deadline, proved nothing afterwards and was written only to a side file on the host.

## The One Route

`.github/workflows/engine-owner-restart.yml`, dispatched on `main`:

```bash
sha=$(curl -fsS "https://engine.smarter.poker/health?cb=$(date +%s)" | python3 -c 'import json,sys; print(json.load(sys.stdin)["releaseSha"])')
gh workflow run engine-owner-restart.yml --ref main \
  -f expected_engine_sha="$sha" \
  -f owner_order='<the owner'"'"'s words, verbatim>' \
  -f ordered_by='Dan, chat, <time> CST <date>' \
  -f reason='<what is wrong, in one line>'
```

When `/health` does not answer, take the SHA from the last `Sealed SHA` line on issue #11599. The four inputs are required; the order, who ordered it and the reason are each at least 12 characters.

The workflow stages `server/scripts/engine-owner-restart.sh` from protected main on the pinned host and starts it as a durable unit. It does nothing to the engine itself.

## What The Host Script Does

1. Writes the order (the owner's words, who, why, the sender, the run) to `/var/lib/club-arena/engine-release-audit.jsonl` as `owner_restart_requested`, before anything else.
2. Refuses, with nothing touched and the reason on the audit as `owner_restart_refused`, when:
   - the seal's desired release is not the SHA in the order, or the container is not that image under that label;
   - a release or intake unit is live, or the seal has a pending cutover;
   - a maintenance break is active;
   - the engine answers and its own last-hand drain is too near for the restart to prove itself first: from 7.5 minutes before a scheduled cycle to the end of that cycle's five-minute break (for the 22:00 cycle: 21:52:30 to 22:05 Chicago). The refusal names the cycle and when it clears. The clock alone refuses nothing else: at any other minute of a cycle's window the order proceeds unless a release is on the host, and an engine that does not answer is never held by the clock;
   - the engine lock is held, or ten minutes have passed since the dispatch.
3. Takes the engine mutation lock a release cutover holds and reads all of the above again.
4. Stops the container and starts the same container. An engine that answered `/health` gets a 45 second grace: on SIGTERM it parks every table after its current hand, releases its ownership and exits inside its own 40 second deadline. An engine that did not answer gets a 10 second bounded stop.
5. Proves the result: a new instance of the sealed release on local and public `/health`, the database leader with a fresh heartbeat, and hands dealt by the new process. If the container, health or leader proof fails it calls the existing forced desired-runtime restore (`engine-supervisor.sh`), which can only bring up the sealed image.
6. Writes `owner_restart_completed` or `owner_restart_failed` to the audit, and a receipt to `/var/lib/club-arena/engine-owner-restarts/<run>.json`.

The workflow then posts one comment on issue #11599 beginning "Owner-ordered restart of the sealed release", with the result, the order and the measured drain and recovery.

## What Players See

Every table stops for the restart. Tables that finish their hand inside the engine's 12 second drain lose nothing; a hand still in flight when the engine stops is voided and its chips returned, as at any engine stop. The December 30 hand restart paused play for about two minutes.

## Reading The Result

| Result      | Meaning                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `completed` | The sealed release restarted, leads and is dealing. The comment gives the drain (`clean`, `deadline` or `forced`) and the seconds from stop to leadership.                                                         |
| `refused`   | Nothing was touched. The reason says who owns the engine. A release that is on the host replaces the engine process itself at the cycle; a drain or break refusal names the minute it clears, so order again then. |
| `failed`    | The engine was stopped and the proof did not hold. `forcedRestore` says whether the sealed runtime was restored. Read the run's receipt and unit journal.                                                          |

Never fall back to SSH when it refuses. A refusal means a release or the engine's own break owns the engine at that minute.

Law: `tests/an-owner-ordered-restart-has-one-audited-route.law.test.ts`. Harness: `tests/operations/engine-owner-restart.py`.
