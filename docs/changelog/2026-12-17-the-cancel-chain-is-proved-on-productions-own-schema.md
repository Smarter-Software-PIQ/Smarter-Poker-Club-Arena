# The Cancel Chain Is Proved On Production's Own Schema (2026-12-17)

Lane: tournaments. Test-only; no migration, no production write.

## Why

Every harness that executed `atomic_cancel_tournament` installed it into the retained financial
catalog in `scripts/ci/fixtures/tournament-cancellation-lane`. Measured against production on
2026-12-17 (read-only `md5(prosrc)`), that catalog held `atomic_cancel_tournament` at `1b55472c...`
(production `c7172f9d...`) and `fn_settle_tournament_refund_exact` at `92265416...` (production
`a6516464...`). A before and after proof of a refactor run there proves an old cancellation, not the
one players get. The functions the cancellation reaches (six levels deep) and the trigger functions on the
tables it writes come to 332, behind 363 triggers, so patching the catalog one function at a time could
never keep up.

## What

- `scripts/ci/test-cancel-chain-on-production-schema.py` restores production's schema-only capture
  (the archive `window-migrations-install-before-merge.yml` exports read-only, artifact
  `window-rehearsal-schema`) into a local PostgreSQL 16 or 17. `bootstrap.sql` supplies the Supabase
  schemas the archive references but does not carry (auth, extensions, cron, realtime, vault, storage,
  net).
- Before any fixture it compares every function `atomic_cancel_tournament` reaches and every trigger on
  the tables it writes with `scripts/ci/cancel-chain/production-identity.json` (332 functions, 363
  triggers, captured from production by read-only SELECT). A miss is COULD NOT TELL (exit 3).
- Each scenario runs in its own copy: `reference-rows.json` (production configuration rows, read-only
  capture) and `base.sql` (one house-board club, four humans, two horses, every wallet 1,000.00), then
  `scenarios/<name>.sql`, which moves money only through production's own creation, registration,
  unregistration and cancellation functions. Scenarios: freezeout with humans and horses (one player
  unregisters and enters again), bounty, mystery bounty, entry ticket. Each cancels and replays the
  cancellation; the cash scenarios assert every wallet is whole and the escrow closed at zero.
- Every row of every table in public, smarter_private and auth is snapshotted after the scenario,
  normalized (generated ids, transaction ids and clock readings removed). With `--after <migration>`
  the same scenarios run again in copies that installed the migration and the snapshots must be
  equal: the before and after proof the shared refund extraction will use.
- `.github/workflows/cancel-chain-production-schema.yml` runs it on PostgreSQL 16 and 17 from the
  newest capture artifact, with no production credential.

## Verified

Local, PostgreSQL 16.11 and 17 (capture from run 50122777481): identity passed, four scenarios passed
on both.

## Not covered, and why

- A started event (re-entries, rebuys): `atomic_cancel_tournament` refuses an event that started, so a
  started event never reaches the refund loop.
- A Diamond event: it returns to `fn_poker_diamond_tournament_cancel` before the chip refund loop,
  and the Diamond Arena is closed.
- A Midway Free Buy promo-funded entry: needs the promo grant fixtures; next on this harness.
