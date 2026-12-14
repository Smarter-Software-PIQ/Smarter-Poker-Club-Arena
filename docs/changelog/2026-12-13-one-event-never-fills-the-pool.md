# One event never fills the database pool (2026-12-13)

## What Dan saw

The owner page "Unintended Delay Between Hands": tournament fold hands delayed for 15 minutes, p95 +1,369 ms over
the 250 ms budget, 91 hands over budget, 0% after a bust, 3% after a seat move.

## What happened, read from production

- Window 02:44-02:55 UTC (20:44-20:55 Chicago), during the first rebuy hour of the Prime Time Free Buy (43-46
  tables, horses rebuy at 90%). Slow fold gaps hit every running event at once (Prime Time, 40 Chip Bounty
  Freezeout, the Sunday 200 satellite, a Spin), in the same minutes: 02:44, 02:46-02:48, 02:50, 02:54.
- Every engine call to PostgREST slowed by the same ~150 ms in exactly those minutes, including a one-row read of
  `tables` (edge p50 110 -> 260 ms; `fn_f06_retain_hand_continuation` 117 -> 262 ms). PostgREST requests in
  flight rose from 14-18 to 26-36 (30 s averages) against a pool of 40. A uniform slowdown of trivial reads is
  pool queueing, not any one slow query.
- What held the connections: `process_tournament_rebuy` calls of the Prime Time event waiting 6-15 s on the
  event's exclusive rebuy lane and its tournament row, and the late-registration and F06 table-lane calls queued
  behind them (Postgres lock-wait log, 02:44-02:50).
- Why that became everyone's wait today and not on earlier days: at the 04:00 cutover of 2026-12-13 the database
  moved 4XL -> 2XL and PostgREST `db_pool` went back to 40 (runbook Part 2, precondition 1). The engine's event
  bulkhead (`eventDatabaseBulkhead.ts`, 2026-11-18) was written in absolute numbers against `db_pool = 100`:
  24 requests per event and 60 for all events, more than the whole new pool. Tournament over-budget hands:
  about 300 a day on 12-04 .. 12-12, 676 on 12-13.

## The fix at the root

- `DB_POOL_SIZE = 40`, and the limits are derived from it: one event at most 40% (16), all events at most 60%
  (24), so 16 connections are out of every tournament's reach. The floor stays 6. A troubled event still halves
  16 -> 8 -> 6. Healthy demand of the largest event measured about 10 engine-side, so a healthy event is still
  admitted synchronously.
- `/health.eventDbBulkhead` now reports `maxPerEvent` and `maxAllEvents`, and the post-cutover audit reads
  throttling against the reported bound instead of a fixed 24 (which would have called every event throttled).

## Hardening

- `server/src/services/supabase/oneEventNeverFillsThePool.law.test.ts`: `DB_POOL_SIZE` must equal the `db_pool`
  the compute runbook names, and the limits must stay fractions of it. A future pool change that does not move
  the engine fails CI.
- The bulkhead tests now assert ratios, not the old absolute 24 / 60.

## Considered and not changed

The engine sends up to four horse rebuys of one event at once (`HORSE_REBUY_INPUT_CONCURRENCY = 4`) while the
database runs them one at a time. Lowering it to one would queue them in the engine instead of in Postgres, but
`aHorseAnswersItsRebuyOfferLikeAClick.law.test.ts` pins that one slow purchase response must not consume another
horse's rebuy deadline (Dan's 90% / 70% rebuy rulings). With the bound fixed, those waiting rebuys can occupy
only their own event's share (they are `normal` priority, behind its hand-path calls) and never another event's.
