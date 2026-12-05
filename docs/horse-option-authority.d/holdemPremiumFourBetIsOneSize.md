# holdemPremiumFourBetIsOneSize: Authority For The Live Switch

**State: OFF (ships dark; off-only under the owner preflop range hold until the lead lifts it by name).** **Evidence NOT MET for NLH** (no replay on real audited decisions yet, as the switch gate requires; the lane's own grade against the bars written before the build passed every bar (lane record `plo-lead7-01TLQer8/l15-find/BARS.md`, sha256 5b372e752ee308c0263da1d850b1bd7e9ef8a620dde6e2e574513995be2dcd5a, graded once). Caveat: on the 14 days of real person-present nodes the option only re-sized 4-bets (no 4-bet became a flat), so its no-harm realised bar had no removed 4-bet to read (n = 0).

Built 2026-12-05 by PLO-OWNER lead-15 worker FIND15 (session 01Gw7aDs); lane record `plo-lead7-01TLQer8/l15-find/BUILD.md`.

- Replay: NOT RUN (the lane grade replayed 14 days of real person-present NLH nodes with its own harness; server/scripts/audited-decision-replay.ts --row has not been run; the option is held off-only)

## What It Does

NLH, preflop, a premium (QQ+, AK) facing exactly a 3-bet, deeper than push/fold (rule 4a territory of `HorseHoldemPremiumAggression`): the 4-bet is priced by rule 4a and made at the one owner-ruled rule-2 size (2.3x the 3-bet plus one per caller), whichever layer proposed it. If that size commits against every jammer the Horse 4-bets to it; otherwise it flats. Without the option the brain's own 4-bet size is a draw (PF-4bet-size, 2.2-2.6x) and its wish to 4-bet rides the preflop strength jitter (V7-strength-jitter); rule 4a priced the drawn size, so the same node 4-bet or flatted by a coin flip. No draw is read by the option. Receipt: `holdem_premium_four_bet_one_size` (per-hand acted receipt).

## Prior anchor

- Baseline: none is read. The option prices no opponent: it changes only which number the existing rule reads (one rule-2 size instead of a drawn size; a node-keyed estimate instead of a shared-stream draw).
- Population weight: none (no people or Horse population table is read).
- Own record: none.
- No unshown cards: only the deciding Horse's own cards and public table state are read.

## What Was Measured (graded once)

- A1 QQ complaint law (hand d4ec1ccd), 200 node-mixed seeds, 6 profiles: option on, no profile takes the path (off: balanced, 26 of 200 streams 4-bet). PASS.
- A2 Phase 3 law (83 real 4-bet-then-fold hands x 5 styles), 200 node-mixed seeds: off 13 hand-style paths, on 0. PASS.
- A3 flag-off: 0 differences in 28,000 (see the PR).
- A4 cost: per-node on/off median 0.98, p99 1.22 (law: measureRelativeCost < 3). PASS.
- A5 no-harm, 14 days of person-present NLH hands where a Horse faced a 3-bet with QQ+/AK (296 hands, 1,636 Horse nodes x 30 seeds): 1,134 node-seeds changed, every one a 4-bet re-sized to the rule-2 size (mean -1.84 bb); 0 to a flat, 0 to a fold, 0 new raises, 0 outside the scope; without the most frequent person 956, same kind. PASS.
- A6 direction: 4-bets get smaller (2.3x instead of 2.2-2.6x x the style's sizing multiplier); at deep spots where only the larger drawn sizes committed, the Horse now flats.
- A7 receipt: law `server/src/engine/aPremiumFourBetIsOneSize.law.test.ts`. PASS.
