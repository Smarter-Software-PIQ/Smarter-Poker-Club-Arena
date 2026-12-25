# styleStealTightBlinds (branch holdem/next-n2-steal-tight-blinds-20261115; pull request number at push)

This option is DEFAULT OFF (`opts.styleStealTightBlinds === true`) and OFF-ONLY in the live switch: its name matches the owner's blind-steal hold, so it cannot be switched on until the owner lifts that hold by name. This file is the evidence gathered so far and what is still owed.

## Mechanism

No-limit hold'em, first in (no raise, no limper) from the cutoff, button or small blind. When every player left to act is credibly tight and not aggressive by the existing style read (HorseTightPlayerExploit.tightNotAggressive), the open bar comes down by half of the fold-equity surplus over the open's break-even, scaled by the weakest read's confidence, at most 0.06 in preflop strength units (HorseTightPlayerExploit.tightBlindsSteal).

## Input fidelity

Reads only the style read of each player left to act, the pot and the Horse's posted chips. Two declared assumptions, not measured here: a blind folds to the open with probability 1 - min(1, 2 x his VPIP posterior mean), and the open priced is 2.5 big blinds.

## Value

Not measured. Owed: a declared paired evaluation against credibly tight blinds and a live read after the hold is lifted.

## Continuation

No new postflop rule: after the open the existing continuation rules play the hand.

## Reach

Fixed inputs (aTightPlayersBlindsAreStolen.test.ts): on the button with both blinds tight-passive the Horse opens more of the 169 starting hands; the count is printed by the test. League card nlh_style_steal_tight_blinds (expected inert: league seats decide with opponent memory off).

## Scope

`nlh` only, cash and tournament, deeper than the push/fold stand-down. Never Omaha, All-In-Or-Fold, bomb pots or bounty events. Stands down when any player left to act is unknown, loose, a maniac, value-heavy, attacking or in release.

## Visibility

Receipts style_steal_tight_blinds_seen and style_steal_tight_blinds_changed_action_seen. Ledger flag styleStealTightBlinds.

## Limits

The fold probability is an assumption, not a measurement of blind defence. Off is byte-identical (pinned: option absent equals option false, decisions and random stream).

## Real-Hand Grade 2026-12-11 (lane lead-18 worker grade3; Evidence NOT MET)

One pre-registered grade on real NLH tournament hands. Bars sha256 `7a5215bc4e8b449db8a85554f0e15f04dce2716ce8072c553fd626cfe6f50ed4`, written and hashed before any data was pulled (lane record `plo-lead16-01BNteGa/grade3/B-steal/`: BARS.md, out/scoreB.json). Code: origin/main eb1efa4bb9a. This option's code and HorseLogic/HorsePreflop are unchanged on the main this file is committed to. The option stays OFF under the owner's steal hold.

- Slice: NLH tournament hands with a person and a Horse seated, created 2026-11-20 06:00Z to 2026-12-11 06:00Z, all formats (bounty events with `--bounty-asof`). The grade replayed 9,521 Horse first-in decisions from CO, BTN or SB, plus 6,470 control preflop decisions (1 in 16 by hash); 49 were refused because their bounty figures were missing. Memory was set as of each decision: tournament history from Nov 1, `--betread-hand-asof`, the as-of HUD and the live switch rows. Seeds were 1, 7 and 42. The registry refuses this off-only style option as an arm, so the harness handed `styleStealTightBlinds: true` to the brain in an uncommitted scratch copy of the replay harness. No engine file was touched.
- Result: **the option changed 0 of 9,521 first-in decisions.** It applied (`style_steal_tight_blinds_seen`) 5 times and never moved an action. It stands down at push/fold depths, in bounty events (4,591 of the first-in nodes) and whenever any player left to act is not read as credibly tight and not aggressive.
- B1 (each added steal priced past 2 SE on that big blind's own as-of fold-to-steal, at least 95% of n >= 20): NOT JUDGEABLE (0 added steals).
- B2 (chips per added steal, mean - 2 SE > 0, n >= 20): NOT JUDGEABLE (0). Reference inputs measured: live Horse weak-hand steals that were not folded to, Nov 1-19, realised -1.60 +/- 0.53 bb at 10-20 bb, +0.27 +/- 0.33 under 10 bb (n 294-332 per band). Prior fold-to-steal with each player counted once: people's big blinds 0.554 (26 players), Horse big blinds 0.498 (186 players).
- B3 (no change against a blind without a record): MET. 1,062 first-in nodes had such a blind, with 0 changes.
- B4 (prize stages unchanged near the money, players left <= 1.5 x paid): MET. 818 nodes, 0 changes.
- B5 (no change outside first-in or in bounty events): MET. 6,448 control nodes and 4,591 bounty first-in nodes, 0 changes.
- B6 speed (replay per decision, median of 3 runs of 300 first-in nodes): p50 on/off 1.01, p99 0.91. MET.
- B7 audited scorer, HVH-TRN2: 0 changed, NOT JUDGEABLE. The audited scorer refuses an off-only arm, so the rows were scored from an uncommitted scratch tree whose only difference removes this option's hold entry.
- B8 flag-off identity: holds on main (latest recorded 0 differences of 34,254); not re-run.

**Verdict: Evidence NOT MET** (B1, B2 and B7 are not judgeable because the option never changes a decision on real tournament hands). The lane's evidence is that people's big blinds under 10 bb fold 68-72% to steals (trn-streets/REPORT.md). Those spots are at push/fold depth, where this option stands down by design, so the option cannot act on that evidence as built. Over all depths, people's big blinds folded to first-in steals 49.8% (n 1,387) and Horse big blinds 51.2% (n 5,401), Nov 1 to Dec 11. A steal priced on a big blind's own measured fold-to-steal at short depth would be a different option, built and graded on its own bars.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 6075; unjudged 0; set HVH-TRN2 restricted; scorer 97e608bb4fe; source placed verdict-only; arm on vs off; replayed 6075 of 7657
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 6075; unjudged 0; set HVH-TRN2 full; scorer 97e608bb4fe; source placed verdict-only; arm on vs off; replayed 6075 of 7657
