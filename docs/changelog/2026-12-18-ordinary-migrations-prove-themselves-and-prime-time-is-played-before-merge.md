# Ordinary migrations prove themselves, and Lightning prime time is played, before merge (2026-12-18)

## Why

- #13646 (Lightning prime time, 20261218031113) was proven while the ruled
  Lightning games converted at five players. #13648 (reissued as 20261218102917) installed thirteen minutes later and moved the conversion
  line to eighteen, so the owner's ruling (15+ players on 2+ tables, 17:00 to
  23:00 Chicago) could not be met. Each file installed and proved itself;
  nothing played the evening against both.
- #13672 (20261218142726) needed three fixes, and each failed CI only after
  push. The only place a migration met production's schema before merge was
  the window rehearsal, whose ordinary half asked "does it install" and never
  asked the file's own `-- @live-proof:`. The proof was first asked by hand,
  on a local restore of the capture artifact.

## What changes

- New job and proposed required check `Ordinary migrations apply, probe and
prove on production's schema` in `window-migrations-install-before-merge.yml`
  (same trust shape as `rehearse`: no environment, no secret, the branch's
  files are data sent only to a throwaway copy). On its own restore it
  installs main's queued ordinary migrations, then the pull request's in
  version order; each file's DO probes run there, and its `-- @live-proof:` is
  asked conjunct by conjunct right after it installs and at the end of the
  queue (`scripts/ci/ordinary-migration-proofs.mjs`,
  `scripts/ci/rehearse-ordinary-migrations.sh`). Conjuncts that read rows a
  schema-only copy lacks are named NOT JUDGED, never passed or failed.
- The same job then plays a Lightning prime-time evening for every production
  row of `public.cash_lightning_prime_time`
  (`scripts/ci/sql/lightning-prime-time-evening.sql`): 15:29 empty floor,
  15:30 ramp, Horses seated table by table, conversion at 15 with nobody
  present, the ring needed until 24 and the pool full at 18, the in-window
  floor check, and the return to ON 18 with no demand after 23:00. The capture
  job reads the rows and their games' configuration read-only
  (`scripts/ci/sql/lightning-prime-time-rows.sql`). A pull request whose
  migrations name a function the evening reads, or a CHECK on `cash_games`,
  fails when the evening fails; others get a warning.
- `scripts/dev/rehearse-migration.sh --wait` (the draft door) now waits for
  the new job too, so a draft migration is proven before it is pushed as a
  pull request.
- `scripts/ci/apply-main-ruleset.mjs` declares the check, pinned to GitHub
  Actions (integration 15368).

## Proof

- Native regression `scripts/ci/test-ordinary-migration-proofs.sh` (six
  cases, PostgreSQL 17, run by `maintenance-window-migrations.yml`).
- On a restore of production's schema (capture of run 50347538926): main as it
  stands fails the evening ("NLH 1/2 Lightning (Midway Union) at 15:30:30
  (ramp): ON line is 18, expected 15"), the exact conflict #13646 and #13648
  left; with #13672's 20261218142726 it passes for both ruled games in 0.3 s,
  and 20261218142726 proves itself (7 probe blocks, live proof TRUE).
- Law: `tests/ordinary-migrations-apply-probe-and-prove-before-merge.law.test.ts`.

## Close-out

- Why it broke: every migration carried proofs about itself only (md5 pins,
  function text, a row count), and the gates asked whether a file installs,
  never whether the ruling still held after the files around it installed.
  The ruling lived in data (`cash_lightning_prime_time`) that no pull-request
  check ever read.
- Hardening: the ruling is now played on every pull request that touches what
  it reads, on production's schema with the whole queue ahead, and a
  migration's own proof is asked before merge instead of after install.
- Not covered: the evening and the proof tooling run from main's checkout
  (pull_request_target), so a pull request that changes the evening itself is
  first exercised by the next migration pull request after it merges; its law
  test and the native regression run before merge.
