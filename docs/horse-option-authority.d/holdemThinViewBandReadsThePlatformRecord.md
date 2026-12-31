# holdemThinViewBandReadsThePlatformRecord: Authority For The Live Switch

**State: SHADOW since audit #306, 2026-12-30T18:26:21Z.** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded yet. Bars written and hashed before the code (lane folder `plo-lead16-01BNteGa/memread28/BARS-PLATFORM-BAND.md`, sha256 `213cc5c34c75b72c6fcfc594577d6c0c5759f3438382ad3ff8f3880aaa130048`); measurement first (`plo-lead16-01BNteGa/memread28/ev/JOB1.txt`, `JOB2.txt`).

Built 2026-12-24 by PLO/NLH lead-25 worker memread28 (branch `agent/plo-lead25/memread28-platform-read`). The first consumer of the shared opponent read (`docs/HORSE-SHARED-OPPONENT-READ.md`, `server/src/engine/opponentKnowledge/consumers.d`).

## Why

Owner, 2026-12-23: Horses must remember the players they meet. Measured that day: the deciding Horse's own view held 9.4% of the hands a new player had played in that game; in Hold'em tournaments a median 3 hands against 503 on the platform. The band read (`HorseMind.bandFor`: a nit raised, a maniac raised, loose caller, tight caller) takes an opponent's raise rate and VPIP from the deciding Horse's own row and only when that row holds 8 hands. From Dec 20 8 PM to Dec 24 9 AM Central the own row held under 8 hands on 60% to 65% of Hold'em tournament reads and 24% to 25% of Hold'em cash reads of a player with 50+ hands on the platform in that game and format; with one memory per Horse and opponent (`horseHoldsOneMemoryOfAnOpponent`) it is still 36% to 41% and 11% to 12%, because a Horse at a new table or event has not been dealt in with him. The floor-window options do not reach this case: they replace the rate only after the own row has passed its 8-hand gate. Root cause: `docs/horse-root-causes.d/a-decision-read-a-thinner-record-than-the-platform-held.md`.

Measured before the build (Hold'em, 108 players, 8,072 player-hands where a deciding Horse held under 8 hands and the platform row held 8+, one step ahead, each player one cluster): squared error against the population rate lower by 0.0314 +/- 0.0071 for VPIP (cash 0.0475 +/- 0.0130, tournaments 0.0200 +/- 0.0082) and by 0.0053 +/- 0.0014 for the raise rate (cash 0.0062 +/- 0.0018, tournaments 0.0048 +/- 0.0022); above zero on every Central day. The source and the scope were chosen on these hands: they are not evidence.

## What It Does

ONLY WHILE SWITCHED ON, in No Limit Hold'em cash and tournaments. Where the own row `bandFor` reads holds under 8 hands and the platform's shared row of THIS game and THIS format holds 8 or more (the exact table-size row with its sibling size, exactly as every exploit read takes it; the wider of its 120-hand and 30-hand windows; public counts of hands, VPIP hands and raise hands), the raise rate and the VPIP of the band read are that row's through the shared opponent read (`decisionOpponentKnowledge`, statistics `holdem.<format>.vpip` and `holdem.<format>.preflopRaise`): the counts shrunk to the population rate (cash VPIP 0.481, raise 0.122; tournaments 0.269, 0.119; measured Nov 22 to Dec 21) at the declared strength. The live rule's confidence `min(1, hands / 25)` and its thresholds (raise rate under 0.10 or over 0.30 on a raising line; VPIP over 0.50 or under 0.18 on a calling line) are applied unchanged.

Unchanged: an own row of 8+ hands (it answers alone, with its floor-window rate where that option is on); the exploit read's own widths (a credible outlier's opening or calling width still replaces the band after this read, on and off); every other read, gate, threshold and estimator; Omaha, short deck and every other game. Never another game, never the other format, never the Horse's individual row (it mixes formats), never the one-record blend. No card is read, shown or not. Nothing says who an opponent is: the same rows give the same read for any user id. No database read, no new store, no boot work.

## How It Combines With The Memory Options

One owner per read, by the order of one `if` chain in `bandFor`. `horseHoldsOneMemoryOfAnOpponent` and `opponentMemoryCountsEveryHand` change what the own row holds; `observerEntryReadsTheFloorRecordWindowed` and `preflopRaiseReadsTheFloorRecordWindowed` change the rate an own row of 8+ hands returns. This option answers only when the own row, whatever it is, holds under 8 hands. Any of them on or off: a band read has exactly one source, and the receipt below marks the decisions this option answered.

## Receipts

Per hand (decision record rule receipts): `thin_view_band_read` (a band read of the decision took an opponent's two rates from the platform row), `thin_view_band_read_moved` (a rate crossed a threshold, so the band differs from the default). Route trail: `src:kn:holdem.<format>.<stat>:<tier>.row`.

## Evidence

Not graded. Bars (BARS-PLATFORM-BAND.md): P0 flag-off 0 differences; P1 prediction on people, VPIP and raise rate each above 0 by 2 SE pooled, each format above 0, both halves of the window; P2 chips of changed decisions, a no-harm bar; P3 the replay's off arm reproduces the recorded action; P4 not passive; P5 one owner per read with each memory option; P6 every opponent alike; P7 cost; P8 receipt. Window: 4 full Central days from the first midnight after the final pin.

## Replay

- Replay: NOT RUN (not graded yet: the window opens at the first midnight Central after the final pin; grade job in the lane folder `plo-lead16-01BNteGa/memread28/job`)

## Tests

`server/src/engine/opponentKnowledge/holdemThinViewBandReadsThePlatformRecord.law.test.ts` (the read, the band, one owner, every opponent alike, whole decisions and cost); `server/src/engine/opponentKnowledge/aDecisionNeverReadsAThinnerRecordThanThePlatformHolds.law.test.ts` (the consumer declaration).

## Grade

One grade on hands from the first midnight Central after the final pin, 4 full days, bars P0 to P8; job `plo-lead16-01BNteGa/memread28/job`. P1 is read on the recorded `or` counts and the players' own hands; P2 to P4 on the replay.

## Off Status

- Off status: booked 2026-12-29. memread28/job/RUN-GRADE.sh.
