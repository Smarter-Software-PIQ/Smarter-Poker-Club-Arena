# A Leaving Seat's Cash-Out Does Not Hold The Next Deal (2026-12-17)

Lane: table-engine (swarm lane cash-leave). Law:
`server/src/engine/ALeavingSeatsCashOutDoesNotHoldTheDeal.law.test.ts`.

## What Broke

On a cash table, when a player (person or horse) left between hands, the next
deal waited for that player's cash-out (`fn_cashout_seat_occupancy`) to answer.

- Settlement's leave step (step 6, the seats lane) awaited every leaving
  seat's cash-out, and the next deal waits for the seats lane.
- `prepareNextHand` awaited the held-departure sweep before returning the
  roster, and the idle loop's safety net did the same.

Measured from production edge logs (read only):

| Window                                          | Calls | Timed out at 10 s | Successes p50 | p90   | p95   | p99   | max   |
| ----------------------------------------------- | ----- | ----------------- | ------------- | ----- | ----- | ----- | ----- |
| Dec 16 (whole day)                              | 307   | 18                | 225 ms        | 4.0 s | 5.6 s | 8.5 s | 9.6 s |
| Dec 17 16:55-19:22 UTC (after the disk restore) | 22    | 0                 | 193 ms        | 4.8 s | 5.5 s | 5.8 s | 5.8 s |

The slow ones line up with row-lock waits in `postgres_logs` ("still waiting
for ShareLock on transaction ... after 1000 ms") at the same seconds. A
timed-out cash-out held the table for the full 10 s, quarantined the chair
(#13431) and was retried at the next boundary, which waited again: about 15 s
of table time for one leaver.

## Why

The deal never needed the cash-out's answer, only the chair kept out. The
chair was already kept out twice over: the deal's candidate filter skips any
seat whose durable `leave_pending = true`, and #13431's unconfirmed-cashout
quarantine exists for exactly "the cash-out may still commit after the deal
started". Waiting was the original between-hands design (2026-08-25 safety net,
2026-09-07 parallel prepare) from when a cash-out was a few hundred ms; nobody
bounded it when the tail grew, and the 10 s `statement_timeout` added on Dec 15
(migration 20261215160638) turned the tail into a fixed 10 s stall.

## The Fix (Root, No Patch)

- `processLeavePending` (server/src/services/supabase/seats.ts) takes a
  `dealWait`. The caller's deal waits at most `dealWaitMs`; a cash-out still
  running then keeps running, untouched. Its outcome (departed, stay-clock
  refusal, Lightning deferral, failure) reaches the same callbacks as before,
  later. Every departure cash-out is registered in flight by occupancy, so no
  later sweep sends a second request while the first is unanswered.
- `ServerTableEngineBase.DEPARTURE_DEAL_WAIT_MS = 1_500`, set from the data
  above: the fast mode (17 of 22 under 350 ms today) still lands inside the
  wait, so the common departure keeps today's exact order; the lock-wait tail
  costs the table at most 1.5 s, inside the 2 s next-hand rule.
- `departureDealWait()` gives the bound to settlement's step 6
  (`readCashHandDepartures`), `prepareNextHand` and `takePreparedLeavePending`.
  A seat still settling is quarantined (`markCashoutOutcomeUnconfirmed`), and
  `isCashoutOutcomeUnconfirmed` answers true for as long as its request is in
  flight, whatever the 35 s clock says. The continuing work is tracked as
  settlement in flight, so stop, drain and teardown join it.
- A late departure gets the release the sweep would have given it, later:
  settlement tears it down (`tearDownDepartedSeats`), the dealing loop releases
  it (`releaseDepartedSeats`). Neither runs on a retired engine.
- Moves land after the leavers: while a leaver is still settling, step 6
  leaves seat moves for the next boundary (a move is a seat write under the
  table lock the cash-out holds) and does not mark the sweep clean.
- Not bounded: tournaments (no leave sweep), a halted table (nothing is
  dealt), and a Lightning game or one whose Lightning switch is not yet read
  (the same exclusion #13540's held-departure cash-out uses). 62 of today's 71
  live cash tables are in non-Lightning games.

Timed-out cash-outs (fix 2): with the bound, a cash-out that hits the 10 s
`statement_timeout` costs the table at most 1.5 s, and its retry at the next
boundary at most another 1.5 s, instead of about 15 s. The 10 s database limit
itself is kept: the data shows real commits at 5.2-9.6 s, so a shorter limit
would turn completed cash-outs into failures and retries (more lock churn, a
longer wait for the player's money) while buying the table nothing once it no
longer waits.

## Money Is Unchanged

The cash-out is the same single `fn_cashout_seat_occupancy` request with the
same arguments; ledger rows, the receipt and the wallet credit come only from
that one transaction. The law drives the real engine doors through the real
`processLeavePending` and `atomicCashout` down to the RPC, once waiting for
everything (today) and once bounded, for a fast, slow, timed-out, failing and
stay-clock-refused cash-out, and asserts identical requests, arguments,
receipts (wallet push), departures, refusals and quarantine. It also pins: the
chair is never dealable while unanswered; no second request while one is in
flight (and exactly one retry after a timeout, as today); a late answer after
the table closed moves nothing more and touches no retired state; the drain
sees the money still moving.

Concurrency with the next hand was checked against the live function bodies
(read only): the cash-out locks `tables` FOR NO KEY UPDATE and only its own
seat row; `fn_cash_capture_hand_manifest` and `fn_f06_begin_hand` take no
conflicting row lock (manifest rows take FOR KEY SHARE through their foreign
key), and `fn_ca_settle_hand_stacks_absolute` locks only the hand's
participant seats, which never include the leaving chair. A cash-out
concurrent with dealing is already a live production path (POST /leave between
hands, #13540's held departure during the push).

## Same Mistake Elsewhere (Found, Not Changed Here)

These also make the deal wait on a cash-out the deal does not need, but the
seat has no durable leaving flag, so the chair's exclusion would rest on the
in-memory quarantine alone and a refusal would cost the seat a hand; each
needs its own proof before it is bounded:

- Horse bank-the-win exits: settlement step 5.x (`bankTheWinExit`, awaited in
  the seats lane) and `runDeferredBankTheWinExits` (awaited, one at a time, at
  the top of `prepareNextHand`).
- Sit-out evictions (`evictExpiredSitOuts`, awaited in the dealing loop) and
  bust releases (`releaseBustedSeat`).

## How It Is Pinned

- `server/src/engine/ALeavingSeatsCashOutDoesNotHoldTheDeal.law.test.ts`
  (15 tests): the identical-money comparison for all five outcomes, the time
  bound, no double request, the quarantine, the drain, the exclusions, and a
  static pin that every deal-path sweep passes `departureDealWait()` and that
  step 6 returns before moves while a leaver is settling.
- `tests/wave7b-engine-history-cache-topups-and-metrics.law.test.ts` follows
  the mechanism: still one parallel join of every cash-out.

## Not Verified Yet

Live effect on the between-hands gap needs the engine release to be cut over
and the 7-11 PM Chicago peak (watch `CashNextHandStart.breach` lines whose
`leave_pending` sub-span exceeded 1.5 s; after the cutover none should).
