# A Boot Never Starts A Unit For A Run That Ended (2026-12-11)

## Why It Broke

At 04:41 CST the engine host was rebooted for a kernel update. At boot systemd started 20 per-run units that were still enabled in `/etc/systemd/system/multi-user.target.wants` for runs that ended between September and November.

- 8 release units (`club-arena-engine-release-v1@<run>.service`). Each ran the wrapper, failed, ran recovery, logged `announcement-only owner retained; no runtime restoration or terminal certification`, and exited 75. The start limit stopped each one after 5 tries, about 3 minutes. Nothing was changed on the engine.
- 12 intake units (`club-arena-engine-intake-v1@<run>.service`). Their script lives in `/var/lib/club-arena/control-staging/<run>/` and was no longer on disk, so each start failed with `status=203/EXEC`. The intake unit has no start limit and restarts after 60 seconds, so they would have retried forever. An operator stopped them by hand.

Both families are enabled on purpose. A release that is cut off by a reboot is picked up again by the next boot, and that must keep working. The defect is that the enablement outlived the run. Three things caused it.

1. Only two endings take the boot edge away. The release unit loses it in the attested terminal cleanup (`server/scripts/engine-release-recover.sh`, the `systemctl disable "$UNIT"` near line 247) or when the wrapper finds no request, intent or pin at all (`server/scripts/engine-release-unit-wrapper.sh`, near line 152). The intake unit loses it only after it has handed off to the release unit, or when it finds no request and no intent (`server/scripts/engine-release-intake.sh`, lines 70 to 84 and 219 to 236). Every other ending keeps it: a release unit whose recovery says the owner is retained exits 75 until the start limit parks it, and an intake that fails permanently exits 1 with its request, its intent and its enabled unit all left in place.
2. The parked verdict is not durable. "Five failed starts in 20 minutes is a dead transaction" is a decision systemd holds in memory. A reboot erases it, the symlink is still there, and the unit gets five fresh tries.
3. The retention hygiene removed the intake script from under its enabled unit. `server/scripts/retain-engine-images.sh` treats an intake request older than 24 hours as dead and prunes its staging directory. It never looked at whether the unit that executes that directory was still enabled. The same script's systemd hygiene only walks per-run unit files, and an enabled template instance has no file of its own, only the symlink, so it never saw these either.

Why it matters: `newer_release_in_flight any` in `server/scripts/engine-release-transaction.sh` treats another run's unit in `active`, `activating`, `reloading` or `deactivating` as a live owner. A stale unit that is mid-attempt is `activating`. A reboot inside the preparation window of a cutover could therefore refuse that cutover with "cannot compete with active runtime owner", and the intake retries kept the host in a degraded state.

All 8 release runs were confirmed on the host to still hold their request and generation pin, with deadlines that passed in early November. None has a terminal result except 41946771405-1, which is recorded as sealed and still kept its request. Retaining the request and pin is intentional, it is the evidence for diagnosis. Re-running it at every boot was never intended.

## What Changed

- `server/scripts/install-engine-supervisor.sh` gains `retire_ended_run_boot_edges`. Every release runs this installer, so it runs on every release, once, before the installer's first daemon-reload. It removes the boot symlink of a release or intake run only when all of this is proved:
  - the run is not the run this install belongs to;
  - the symlink is the one systemd made for the frozen v1 template;
  - the run's own not-after deadline has passed, read from its request and its intent, which must agree, or no record of the run is left at all;
  - systemd holds nothing for the unit: it is inactive or failed, it has no queued job, and it has no main or control process.
- A run in flight is never touched. A unit that is starting, running recovery, waiting between two restarts, or queued by a boot that has not started it yet keeps its boot edge, however old its deadline is. A run whose deadline has not passed keeps it even if its unit has failed.
- Anything that cannot be read leaves the edge exactly as it was: systemd not answering, an empty answer during a systemd re-exec, a missing field, a malformed or disagreeing request, a request that is not a regular file, a generation pin without its request, or an install that names no run key.
- Only the symlink is removed. The request, the intent, the generation pin and every other record stay. Nothing is stopped, started, disabled through systemd or reloaded by this step. It cannot fail the install: any error prints a warning and the install continues.
- `server/scripts/retain-engine-images.sh` no longer prunes a staging directory while that run's intake service or path unit is still enabled. The script an enabled intake unit executes now stays on disk until the boot edge is gone, so an enabled intake unit can no longer fail with `203/EXEC` and loop.
- No pinned or frozen file changed. The v1 wrapper, both unit templates, `engine-release-recover.sh`, `engine-release-intake.sh`, `engine-release-transaction.sh` and `engine-release-seal.py` are byte for byte the same, so no hash table and no runbook line citation moved.

Two options were looked at and rejected.

- A boot guard inside the unit (`ConditionPathExists=` and a start limit for the intake unit). The unit templates are frozen byte for byte, and a drop-in is not possible for the intake unit: `engine-release-seal.py`, `scripts/ci/withdraw-waiting-engine-release.py` and `scripts/ci/read-scoped-release-recovery.py` all require an empty drop-in list on it. A drop-in there would break withdrawal and the custody proofs.
- Retiring the edge inside the wrapper or the recovery script at the moment the run gives up. The wrapper is frozen, the recovery script is pinned by hash, and neither can see the moment that matters, because it is systemd, not the script, that decides the fifth failure was the last.

## How The 20 Units On The Host Get Cleaned Up

By the next release that installs a control generation built from this change. All 20 have a deadline that passed weeks ago and all 20 are idle in systemd, so the installer step retires all 20 symlinks in that one install and logs one line for each under `[install-engine-supervisor] ended-run boot edges:`. Their requests, intents and pins stay where they are. No manual step is needed. If a reboot happens before that release, the 20 units start once more exactly as they did this morning, and the 12 intake units have to be stopped by hand again.

## What Is Not Covered

- The step runs when a release installs its control generation, not at boot. A run that ends after the last install is still started by a reboot that comes before the next install. For a release unit that is bounded by the existing limit of 5 starts in 20 minutes. For an intake unit the script is now still on disk, so it runs and exits instead of looping on `203/EXEC`. A strict guarantee at boot needs a version 2 unit family with its own guard, which is a protocol migration and was not attempted here.
- The intake unit still has no start limit. It cannot get one without changing the frozen template or adding a drop-in.
- A release unit that was parked by its start limit after its deadline loses its boot edge at the next install. Before this change a later reboot would have given it five more tries. If such a run had left the engine without its desired runtime, that reboot no longer retries its recovery. The release that performs the install is on the host at that moment and handles that state itself, and the run can still be started by hand because its request and pin are kept.
- A run whose request cannot be read keeps its boot edge forever. That is the fail closed choice. The installer names it in a `kept` line on every release so it is visible.
- `club-arena-engine-legacy-reconciliation-v1@` units are not handled by this step.
- Found while investigating and not changed: the failed-routine custody proofs in `engine-release-seal.py` require an empty drop-in list on the release unit too, and the release unit has had two drop-ins since November 5. That may be why the 8 retained owners can never prove their custody. It needs its own investigation.
- This was verified with the real script text against a temporary unit directory and a stubbed `systemctl` on a Mac. It was not run against a live systemd.

## Prevention

Law: `tests/a-boot-never-starts-a-unit-for-a-run-that-ended.law.test.ts`. It cuts the real function out of the installer and the real hygiene program out of the retention script and runs them. It proves that a parked release unit and a permanently failed intake unit lose their boot edge and keep their records, that the 20 units of this morning are all retired in one install, that a run in flight in six different systemd states keeps its edge, that the active run is never even queried, that nine kinds of unreadable state change nothing, that the step only ever reads systemd, that it runs before the first daemon-reload, and that a week-old staging directory survives while its intake unit is enabled and is collected once the edge is gone.
