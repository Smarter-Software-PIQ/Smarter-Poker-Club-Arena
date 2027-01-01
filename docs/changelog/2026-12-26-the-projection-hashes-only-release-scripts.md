# The release projection hashes only the scripts the release reaches (2026-12-26)

## What broke

The 07:00 Chicago cycle on 2026-12-26 shipped nothing. The readiness check
refused the certified build `1db4df7ac88f` with
`CONTROL_INPUTS mismatch vs origin/main (RC=3): server/scripts/plo6-equity-scale.ts`.
That file is a PLO6 equity table generator. No release workflow, no line of
`server/Dockerfile`, no qualification lifecycle script, nothing in
`server/standby` and no release helper reads it. A Horse-lane edit to it after
certification still made the certificate unselectable.

It was the third cycle lost the same way:

- O9, 2026-11-22: edits to the offline opponent HUD scripts disqualified two
  certified candidates.
- O31, 2026-11-26 07:15 Chicago: #12085 edited the Horse research league
  `server/scripts/oop-reraise-range/league.ts`, and the 10:00 cycle had nothing
  to ship.
- 2026-12-26 07:00: `plo6-equity-scale.ts`, as above.

## Why it broke

`projection(sha)` in `scripts/ci/read-engine-prequalification.py` decides
whether a certificate can serve with the current release controls: the
certified commit's projection must equal the control commit's. It hashed the
whole of `server/scripts` minus a deny-list
(`NON_RELEASE_SERVER_SCRIPT_PREFIXES` and `NON_RELEASE_SERVER_SCRIPT_EXACT`).
So every script was a release control unless somebody had listed it as not
one. O9 and O31 each fixed the incident by adding the incident's family to the
deny-list. The next research script was outside the list, so it failed in the
same way.

The defect was the default. A deny-list fails closed at release time, when an
unknown script stops a cutover. That is the most expensive time to find out.
The law that proves what the release reaches
(`tests/the-release-projection-names-only-release-files.law.test.ts`,
`releaseClosure()`) already existed. It was used only to check the deny-list
did not exclude a reached script. Nothing used it to decide what the projection
should contain.

## What changed

- `read-engine-prequalification.py`: the deny-list is gone. The projection
  hashes a `server/scripts` path only when it is in `RELEASE_SERVER_SCRIPTS`,
  which lists the 50 files the release reaches. `server/scripts` stays a
  `CONTROL_INPUTS` directory, so the workflows that follow "the newest commit
  touching CONTROL_INPUTS" still hold the whole directory. The O4 pure-test rule
  and `server/src/maintenance` are unchanged.
- `scripts/ci/backup-freeze-baseline.py` (its own AST copy of the filter) and
  `scripts/ci/release-control-paths.mjs` (the text parser behind the required
  `Migration merge window` status) now read the allow-list. Neither treats a
  missing or empty list as "nothing is a control". The Python parser raises,
  and its caller then fails open as before. The JavaScript parser throws, and
  its fallback holds every `server/scripts` file. `three-hourly-readiness.py`,
  `step-down-past-held-migration.py` and `draft-revert-bad-commit.py` call the
  reader module or read `CONTROL_INPUTS` itself, so they agree with no change.

## How it cannot come back

The fail-closed point moved from the cutover to the pull request that creates
the reach. The law now checks four things:

- (a) Every file the closure reaches is in `RELEASE_SERVER_SCRIPTS`. If one is
  missing, the law fails, names the file and the surface that reached it, and
  says "add it to RELEASE_SERVER_SCRIPTS".
- (b) Every listed file is reached. A stale entry would widen the projection
  again, so the law fails with "remove it". The list must equal the closure.
- (c) On a real git history, edits to `plo6-equity-scale.ts`, the O31 league,
  a new unknown script and a new nested family leave `projection()` unchanged.
  An edit to `engine-release-transaction.sh` changes it.
- (d) On a fixture tree, a release script that newly names an unlisted helper
  is refused by the same verdict, with the add-it message. Listing the helper
  is the whole fix.

`tests/non-release-server-scripts-are-unreferenced-by-release-surfaces.law.test.ts`
(O9) is now a second, independent check. It uses a direct whole-word reference
search instead of the transitive walk, and proves that no unlisted script is
named by any release surface, the listed release scripts included.
`tests/operations/engine-prequalification.test.py` replays the three incident
files against `projection()`, `backup_projection()` and `read()`.
`tests/a-release-control-change-merges-only-after-a-cycle.law.test.ts` pins
that the merge-window classifier agrees with `projection()` on every tracked
file. It also pins that an edit to an unreached script no longer holds a pull
request to the merge window, and that an empty allow-list is refused.

## Scripts that left the projection

The deny-list default meant some operator tools were hashed although no
release surface runs them. Under the closure they are now outside. Examples are
`engine-release-switch-rows.py` (the custodian's hand-run preflight;
`02ec081a` once staled bookings by editing it three minutes before a freeze
notice), `engine-image-archive.py`, `runtime-settings-publish.ts`,
`reconcile-legacy-sealed-release-v1.py` and the `phase*` assembly scripts the
release does not name. A release workflow that starts running one of them fails
its own pull request until the script is listed.

## Release effect

This is a release-control change. `read-engine-prequalification.py` is itself a
`CONTROL_INPUTS` file, so merging it changes every commit's projection, and
every existing Backup certificate becomes unselectable until a new one is
earned. It merges only inside the merge window after a cycle seals.
