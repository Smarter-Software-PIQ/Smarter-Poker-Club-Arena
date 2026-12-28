# opponentReadIsNotWithheldOnAHandCount: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its declaration (lane record `plo-lead16-01BNteGa/shm28/shm-read/DECL-USE-ii.md` with Amendment 3, sha256 `592e3b5245a8d5aa...`, 2026-12-27 Chicago) was hashed and countersigned by lead-28 before any hand of its window; the code draft existed when Amendment 3 was written and the option had not been run on any hand.

Built 2026-12-27 by PLO/NLH lane worker gate28 (branch `agent/plo-lead28/read-credible-is-not-withheld`) on lead-28's order, after the owner's complaint of the same day (heads-up Sit & Go 63482f63).

## Why

The Hold'em maniac sample gate (`holdemManiacSampleGate`, on) asks 15 decayed hands AND that his raises per hand are credibly (0.90) above the table size's regular line. In the owner's 20-hand match its own 0.90 test was met before hand 9 and the 15-hand count was never met. A count stood in front of a statistical test that was already sufficient. Root cause: `docs/horse-root-causes.d/a-hand-count-stood-in-front-of-a-credibility-test-that-was-already-met.md`.

## What It Does

With the option on (`HorseMind.opponentRead`):

- Hold'em, where the sample gate is on: the two counts (15 decayed hands, 8 decayed re-raise chances) are not asked. The raise route is decided by the gate's own test, unchanged: P(raises per hand > the regular line) >= 0.90 on Beta(cell mean x 6 + raises, (1 - cell mean) x 6 + hands - raises). The re-raise route by P(re-raise rate > 0.25) >= 0.90 on the same kind of posterior (`withManiacCredibilityGate`). Heads-up, by the engine's own start: the raise route opens at the 8th straight raise, the re-raise route at the 5th straight re-raise.
- Omaha: the 0.90 disproof of the presumed aggressive raiser is asked from his first hand, not from 15 decayed hands (`presumedAggressorRead`).
- Heads-up PLO4, PLO5, PLO6: the raises-per-hand statistic engages over the lower of the cell's own edge (0.4994 / 0.5581 / 0.5910) and one half of all hands (`headsUpOmahaRaiseEnvelope`). PLO4 does not move.

Every line, start, weight and credibility is an existing one, except the heads-up line of one half, which is structural (each player has the button every second hand). No fitted number, no identity, no card of his, no random draw. Where the sample gate is off the Hold'em part reads nothing.

Receipts: `opponent_read_not_withheld_seen`, `opponent_read_presumption_disproved_early_seen`, `opponent_read_heads_up_raise_line_seen` (occurrence counters of the option acting on a read).

## Prior anchor

- Baseline: every read as it is today, kept wherever no count stood in front of a met test.
- Population weight: the cell's pooled rate at 6 pseudo-chances (`EXPLOIT_PRIOR_STRENGTH`), today's own start. Not fitted on people; shm-read's heads-up fit is NOT used (the event counting is not reconciled with the engine's).
- Own record: the short shared memory's row of the player (half-life 30 hands), as today.
- No unshown cards.

## Evidence

Not graded. Laws only, and the replays in the lane record `plo-lead16-01BNteGa/gate28/` (see the pull request for the counts). Known limits: G7 of the declaration (heads-up Omaha) needs 20 players and may be too thin; the re-raise test is stricter than a bare count on thin evidence (four of four re-raises is 0.88).

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; the owner's 20 hands and a pre-Dec-14 heads-up set are replayed with the live switch rows in the lane record gate28, reported in the pull request)

## Tests

`server/src/engine/aCredibleOpponentReadIsNotWithheldOnAHandCount.law.test.ts` (RED arms on the old code: 8 to 18 straight raises unread; six of six re-raises unread; ten quiet Omaha hands still presumed; an 80% raiser unread in heads-up PLO5 and PLO6. GREEN with the option; a regular is not a maniac at any sample; two or three events do not flip it; off equal to absent and to a truthy non-boolean; through `HorseMind.opponentRead`), `server/src/engine/aCredibleOpponentReadIsNotWithheldOnAHandCountIsFast.law.test.ts` (on under 1.5 times off), `server/src/engine/noOpponentReadWaitsOnARawHandCount.law.test.ts` (the census).

## Off Status

- Off status: needs a test. Built 2026-12-27; its window opens at the first midnight Central after the code is live with the option in shadow, not before 2026-12-29, bars G1 to G7 of the countersigned declaration. The lane lead (lead-28) books the test and rules on the switch.
