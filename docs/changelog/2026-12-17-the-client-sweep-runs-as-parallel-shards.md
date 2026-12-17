# The Client Sweep Runs As Parallel Shards

## What Broke

Post-Deploy E2E's client verdict took one to three hours. In run 50031564626 the `Client browser verification` job
queued 58 minutes behind the production lock, then ran 2 h 05 min (11:28 to 13:33 UTC); 88 minutes of that was the
step "Run the specs that need a deployed page", and 62 minutes of that step was ONE sequential Playwright invocation,
`sweep.json` (twenty spec paths including `tests/e2e/routes`). Newer publishes replaced the queued client jobs of runs
50031213162 and 50044557336 while it ran.

## Cause

The sweep ran with `--workers=1` in the client job because every authenticated journey in it shared the job's one
reserved account, and parallel documents on one account overwrite each other's durable preferences. Accounts have been
isolated per job (`production-e2e-account.mjs create`) since then, but the sweep was never split, so the slowest part
of the certificate stayed serial.

## Change

- New job `production-e2e-sweep-shard` in `post-deploy-e2e.yml`: four shard jobs in parallel with the client job,
  gated exactly like it. Each copies the client job's own steps verbatim (job-token Prove, checkout, retained runtime,
  install, browsers, live read, spec alignment, isolated account, staff, template and Lightning access, row-delivery
  target, and the always() row target, fixture and hard-delete cleanups), so each shard has its own isolated account
  with the same safeguards, and runs the client job's `run_suite` verbatim on a fixed list. Fixed lists, balanced by
  that run's measured per-file time: 1 `mobile-lobby-chrome` (12.7 min), 2 `production-mobile-lobby-chrome` (11.8),
  3 `tests/e2e/routes` (16.1), 4 the other seventeen (14.0). Each uploads `sweep.json`, its non-verdict files and a
  receipt `shard.json` with the live SHA it read and its exit code.
- In the client job, the sequential sweep invocation is replaced by `scripts/ci/collect-sweep-shards.sh`: it waits
  (bounded) for every shard job of the run, downloads each artifact and merges them with
  `scripts/ci/merge-sweep-shards.mjs` into the same `e2e-report/sweep.json`. Every verdict step after it (actually-ran,
  annotations, mobile skips, `release_window`, `phase1_release`, `phase1_verdict`) is unchanged. A missing or mislabeled
  shard writes no merged report and fails; a shard that read another live SHA adds a superseded non-verdict; a red shard
  keeps `sweep_rc` red, exactly as before.
- The release window still opens with the client job's live read, each shard's read must equal it, and it closes after
  the merge. The Phase 1 bracket around the three Phase 1 journeys in the client job is untouched.
- `stood-down-is-not-green` also waits for the shards.

## Proof

Replay on run 50031564626's real reports (`post-deploy-playwright-report` artifact): the 121 MB `sweep.json` was split
into the four pinned shards (12.7, 11.8, 16.1, 14.0 min; 388, 26, 189, 194 passed) and merged back. Outputs of
`assert-e2e-actually-ran.mjs` (70 lines), `annotate-e2e-failures.mjs` (the same three failures),
`classify-fixture-absence.mjs` and `report-mobile-e2e-skips.mjs` (and its JSON) are byte-identical for the sequential
and merged reports. `collect-sweep-shards.sh` run end to end against a stand-in `gh` serving those four artifacts gives
the same merged stats (797 passed, 3 failed) and the same actually-ran output; with shard 3 withheld it writes no
`sweep.json`, exits 1, and actually-ran fails.

## Wall Time

Before, run 50031564626: the deployed-page step 88 min, the client job 2 h 05 min running (3 h 03 min from queue).
After, same shape: the shards run alongside the client job's 27 min of earlier steps (each about 25 min: about 8 min of
setup plus 12 to 16 min of tests), so the deployed-page step is the named suites (25 min) plus the merge, about 27 min,
and the client job about 1 h 04 min running. The production lock is held about an hour less, so fewer certificates
queue behind it. Measured numbers need the first run on main.

## Hardening

`tests/the-sweep-shards-cover-every-suite.law.test.ts`: the shard lists' union is exactly the pinned sequential list
with no repeats; the client job collects every pinned shard and no longer runs the sweep itself; each shard runs the
client job's exact `run_suite`, env and account steps (compared as parsed YAML); gating, environment and needs match
the client job; a stand-down waits for the shards; and the merge's missing, superseded, red and mislabeled cases.
Pins moved in the same commit, each with a note: five to six `recheck-superseded-failures` calls, twelve to thirteen
browser jobs, three spec-alignment steps (the shard copy pinned identical), the sweep list read from the shard job, the
Stats-before-sweep order read from the collector, and the shard job on the supported browser image.
