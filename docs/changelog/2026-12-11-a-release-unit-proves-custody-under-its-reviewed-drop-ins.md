# A Release Unit Proves Custody Under Its Reviewed Drop-Ins (2026-12-11)

## Why It Broke

Two custody proofs read `systemctl show` for a per-run release unit and required its `DropInPaths` to be empty.

- `failed_routine_unit_snapshot` in `server/scripts/engine-release-seal.py`. Every proof a later release uses to retire a failed owner goes through it: the never-announced owner, the pre-guard checkpoint owner, and the legacy checkpoint owner. The condition has been there since 9f8219ae080 (#9231, November 1).
- `loaded_stop_contract` in `scripts/ci/withdraw-waiting-engine-release.py`. The expired announcement cancellation calls it before it stops anything. The condition has been there since d6ed6976d6f (#8878, October 31).

The reason for the condition is sound. A drop-in can change what a unit executes, so "this is exactly the frozen v1 unit" is not proved while an unknown drop-in is loaded.

Then the installer started writing drop-ins itself.

- 2683ec2e4ad (#9669, November 6, 1:30 AM Chicago) added `bounded-restarts.conf` beside the frozen release template, so a dead transaction is parked after 5 starts in 20 minutes. The same file had been placed on the host by hand on November 5.
- 5497854bc0c (#12620, December 3, 7:12 AM Chicago) added `hygiene-write-paths.conf` in the same directory.

Neither commit touched the two proofs or their tests. Every test fixture kept feeding an empty `DropInPaths`, so the tests described a host that no longer existed.

On the production host every release unit now lists both files, including one that ended cleanly. This was read on the host on the morning of December 11 for `club-arena-engine-release-v1@48783121179-1.service`, the 7:00 AM cutover of that day: inactive, dead, disabled, and both drop-ins listed. Fed those facts, `failed_routine_unit_snapshot` refused. With the list blanked and nothing else changed, it proved. So since November 6 neither proof could succeed for any release unit. The intake units list no drop-in and were never affected.

No refusal from this was found in the host journal between November 20 and December 11. It was a standing defect, found while investigating the 4:41 AM reboot of December 11, not the cause of an incident.

## What Changed

- `server/scripts/engine-release-seal.py`: new `RELEASE_V1_REVIEWED_DROPINS` (the two installer paths and the sha256 of their bytes) and `failed_routine_dropins_reviewed`. `failed_routine_unit_snapshot` calls it in place of the empty check.
- `scripts/ci/withdraw-waiting-engine-release.py`: the same two constants and `reviewed_release_dropins`. `loaded_stop_contract` calls it in place of the empty check.
- The rule is the same in both places:
  - an empty list passes, as before, and no file is read;
  - otherwise the unit must be a `club-arena-engine-release-v1@<run>.service` unit;
  - every listed path must be one of the two reviewed paths, and none may be listed twice;
  - every listed file must be a regular file, owned by root, not writable by group or others, read without following a link, in a directory that is itself a real root-owned directory, and its bytes must hash to the reviewed value.
- Anything else refuses exactly as an unreviewed drop-in always did: another path, the reviewed file name in another directory, a duplicate, a symlink, a missing file, a missing or linked directory, different bytes, or any drop-in at all on an intake unit.
- One reviewed drop-in on its own passes too. That was the state of the host between November 6 and December 3, and it is no weaker than the pair.
- The two scripts are standalone, so each carries its own copy of the two constants. The law test below reads the installer heredocs, computes both hashes, and requires both scripts to carry exactly that map. A future edit to either drop-in in the installer fails the law until both proofs are updated in the same change.
- `scripts/ci/read-scoped-release-recovery.py`: `RETAINED_REFUSAL_SOURCES` names the new seal bytes, and the previous pair was appended to the end of `RETAINED_REFUSAL_PRIOR_SOURCES`, the same move every earlier seal or transaction change made. No other table named the old seal hash.
- `scripts/ci/source-contract-inputs.json`: the recorded hashes of the withdrawal script and its test moved to the new bytes.
- Fixtures now describe production: `tests/operations/engine-hourly-maintenance.py` feeds the real two-path list for the release unit, and `tests/operations/waiting-engine-release-withdrawal.test.py` proves the stop contract under the real list and refuses seven broken variants of it.
- `failed_custody_unit` in `scripts/ci/read-scoped-release-recovery.py` was deliberately not changed and still requires an empty list. It observes only the pinned historical run 41349091113-1, it grants no authority to retire anything, its verdicts are part of retained observations whose meaning should not move, and the reader is limited to fixed systemd metadata, so it should not start reading files under `/etc/systemd/system`. Its first requirement (the sealed release is still the October 29 image) no longer holds on the host, so it does not reach the unit check in production anyway.
- `engine-release-transaction.sh`, `engine-release-recover.sh`, the unit wrapper, both unit templates and the installer are byte for byte the same. The runbook cites no line of the seal script, so no citation moved.

The seal script runs from the immutable control generation of each run. This change is used by generations installed from the first release built from it onward. A generation that is already on the host keeps the script it was installed with.

## What Happens To The Eight Retained Owners

Nothing, and that is the decision. They stay as inert evidence.

The eight release units from November 4 and 5 (41946771405-1, 41995246530-1, 42052195767-1, 42099609162-1, 42126015699-1, 42131597287-1, 42139090188-1, 42143493177-2) are not retained because of the drop-in check. Their own recovery never reaches it.

- Each one runs the seal script of the generation it is pinned to. All eight generations hold the same script (sha256 beginning 3d274baa), from before #9630.
- For seven of them recovery calls `prove-expired-recovery-announcement`. In that old script its first check requires the sealed release to be the October 29 image eed06fe5. Production left that image on November 5, so the check fails every time. This is the defect #9630 fixed on November 5 at 9:25 PM Chicago, after all eight generations were installed.
- The eighth, 42143493177-2, has no activation entry. Its old script cannot read the maintenance schedule policy, which changed shape on November 21, so recovery stops at "runtime entry disposition unknown".

A pinned generation is immutable, so no change to the repository reaches those units' own start. This change does not retire them and was not meant to.

They are harmless once the boot edges are gone. #13158, merged the same morning, removes their boot symlinks at the next control generation install. After that no boot starts them, and a parked failed unit is not counted as a live owner. Their requests, intents and generation pins stay on disk for diagnosis. Nothing is to be deleted by hand.

## What Is Not Covered

- The cancellation tool still admits only an owner whose unit is `active` or `activating` (`collect_cancellation_admission`). An owner parked in `failed` by the start limit is refused there, with or without this change. Retiring a parked owner needs a new admission class and its own review.
- There is no cancellation profile for an owner with no activation entry, such as 42143493177-2.
- An owner pinned to a generation from before this change keeps the old seal script. If such an owner is ever resolved by a later run, the later run's own (new) seal does the proving, so this only matters for a proof the old generation runs itself.
- If the installer ever changes the bytes of a drop-in, a generation installed before that change will refuse a host that already carries the new bytes. That is the fail closed direction. The owner stays retained until a newer generation proves it.
- The rule does not look at what a reviewed drop-in says, only that its bytes are the reviewed bytes. Review of the content happens when the installer changes, which the law forces to be the same change as the proofs.
- Whether any failed owner was refused for this reason between November 6 and November 20 is not known. The host journal searched starts at November 20.
- This was verified with the real functions against a temporary directory on a Mac, with file ownership masked because the test user is not root. It was not run against a live systemd or on the production host. `tests/operations/failed-routine-custody-systemd-fixture.py` is Linux only and was not run.

## Prevention

Law: `tests/a-release-unit-proves-custody-under-its-reviewed-drop-ins.law.test.ts`. It reads the two heredocs out of `install-engine-supervisor.sh`, hashes them, and requires both proof scripts to carry exactly those paths and hashes, once each. It then runs the real `failed_routine_unit_snapshot` and the real `loaded_stop_contract` against a temporary drop-in directory through each script's own file reader, over 31 cases: an empty list, the reviewed pair in both orders, each drop-in alone, an extra drop-in, a foreign path, the right file name in the wrong directory, duplicates, malformed separators, altered bytes, swapped bodies, an empty file, a symlink, a missing file, a missing directory, a linked directory, a directory in place of a file, a world-writable file, bytes that are not text, and both intake unit types with and without drop-ins. Both proofs must give the same verdict on every case. It also requires that neither script has a second place that reads the drop-in list, that the installer writes no drop-in for an intake unit, and that the historical observation in the reader still accepts only an empty list.

The law fails on the code before this change (26 of its 28 tests) and passes with it.
