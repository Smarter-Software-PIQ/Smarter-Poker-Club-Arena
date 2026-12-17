# An Intended Wait That Overruns Alerts On Its Own

## What Was Reported

The Unintended Delay Between Hands alert (incident 7c5dcaa6) correctly skips the waits a tournament owes its players: the hand-for-hand bubble barrier and, since #13500, the Mystery Bounty activation hold (every table waits for the slow table to finish so the chests open on one boundary). Because those waits are skipped, a real freeze inside one was never reported. A mystery hold stuck for five minutes looked intended. Players also sat 11 to 45 s during the mystery hold with nothing on the felt that said why, so the wait read as a freeze.

## When It Broke

The blind spot is as old as the owed-hold exclusion: hand-for-hand from the first owed-wait grading, and the Mystery Bounty hold from #13500, which added it to ca_tournament_hand_for_hand and so to the exclusion.

## What Was Measured (Production, Read Only)

- ca_tournament_hand_for_hand, last 7 days: 105 intervals holding 2,582 waits between hands. p50 6.25 s, p90 34 s, p95 47 s, p99 145 s, p99.9 348 s, max 365 s.
- All 25 waits over 180 s sat at minutes 54 to 56: the tournament's own :55 break (one also crossed maintenance). Those are a different owner, and the watch stands down for them.
- Outside breaks the longest wait was 145 s (2026-12-11 9:49 PM Chicago), then 86, 85, 85 and 83 s. Mystery holds: 82, 78 and 59 s.
- Human tournament hands, last 3 days (2,997 hands): p50 36 s, p99 107 s, p99.9 142 s, max 157 s; none over 180 s. A hand-for-hand wait is "the slowest table finishes its hand", so its normal ceiling is the longest real hand.

## The Bound

INTENDED_WAIT_MAX_MS is 180 s. The owner's example of 2 minutes would have paged on the 145 s wait and on any of the 14 hands over 120 s in three days, all healthy. 180 s is above the longest hand seen (157 s) and the longest wait outside a break (145 s), and well under the five minute freeze the report describes. A second, faster signal fires at 30 s (UNCAUSED_WAIT_MAX_MS) when every table in the hold is parked and none is playing a hand: a barrier with no hand in flight has nothing left to wait for, so that is a stuck release, not a slow table. The watch checks every 5 s and only while a hold is armed.

## The Fix

- Engine: each table stamps when it parks at the between-hands gate (awaitPauseGate) and clears it when a hand really starts (startExactController) or the gate is released. The pause safety walk returns to the gate without dealing, so it does not restart the clock.
- Tournament manager: syncIntendedWaitWatch arms an interval while the hand-for-hand barrier or the mystery hold is owed (called from recordHandForHand, the single place both holds are recorded). observeIntendedWait feeds IntendedWaitWatch (server/src/tournament/intendedWaitWatch.ts). It stands down while another owner holds the tables (break, stage end, add-on, satellite boundary, successor drain, bounty-only final two, maintenance, seat moves), fires once, and resolves when the hold ends or a table deals.
- Alert path: raiseEngineAlert and resolveEngineAlert, the same path as every engine alert, so it reaches engine_alerts and the Production Alerts fleet. alertname ClubArenaIntendedWaitOverran, component intended-wait:&lt;tournament id&gt;, critical. The summary and labels name the tournament, which wait overran (hand-for-hand or Mystery Bounty hold), the reason, the seconds waited and the parked and holding tables. The description says not to release the hold by hand, because the mystery hold protects the chest payouts.
- Classification: migration 20261217192731 classes ClubArenaIntendedWaitOverran as table_liveness, critical (data only). Without it the alert would land in the unclassified fallback, which the every-emitted-alert law forbids.
- heldTableStall's hand_for_hand_overlong census accepts the mystery hold owner too.
- Felt: while the mystery hold owns a parked table the engine adds mystery_bounty_hold to pause_owners in the idle snapshot it already broadcasts. selectBoundaryHoldBanner shows "Chests Opening: Mystery Bounty Chests Open When Every Table Finishes Its Hand" and removes it when the hold is released. A break or maintenance banner still wins.

## Why Ready Tables Are Not Released Sooner

The hold exists so no hand deals before the chests are sealed. Releasing a table that has finished its hand would let it deal a hand that is still under the flat-bounty rules while the phase is opening, which is the 2026-09 failure (13 events paid flat bounties instead of chests). The activation also waits for every table to be between hands; tables that keep dealing would keep the slow table's peers in hands and can starve the activation. The chest payout path depends on the whole field crossing one boundary, and no existing law can prove a partial release gives the same rows, amounts and receipts. So the hold is unchanged; only its presentation and its alarm changed.

## How It Is Pinned

- server/src/tournament/aStuckIntendedWaitAlerts.law.test.ts runs the real manager and engine methods under fake timers: a normal 11 to 45 s mystery hold never alerts; a stuck mystery hold fires once at 180 s with the tournament and wait named and resolves on release; an all-parked hold fires at 30 s and not before; an hour of hand-for-hand at the measured waits (including 145 s and a safety walk) never alerts; breaks, maintenance and seat moves stand the watch down; the interval exists only while a hold is armed; and the bound stays between 157 s and 180 s.
- tests/chests-opening-shows-during-the-mystery-hold.law.test.ts drives the broadcast idle payload through mapEngineSnapshot and selectBoundaryHoldBanner: Chests Opening shows during the hold and is gone after release.
- Both laws are registered in docs/laws.d.

## Shipping

Engine and tournament manager changes ride the next certified engine cutover. The Chests Opening banner is client code and publishes on merge per PUBLISHING.md (it shows once the engine that broadcasts mystery_bounty_hold is live). The migration goes through the migration window applier.
