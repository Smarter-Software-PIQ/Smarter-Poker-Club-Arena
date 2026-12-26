# omahaCardImpact: authority for the live switch

Owner order of 2026-11-15 12:10 America/Chicago. Evidence NOT MET; a live read is owed after the release. HARM TRIAL ADMITTED for plo45 question 70336f6d0fafb0858b621086ab8c3aef70ea844c3ab902226bece799eab21b9a.

## What it does

PLO4/PLO5 cash heads-up turn or river with nothing to call: the chosen check or bet is priced beside a check and every bet size against the opponent's range as the last card left it, and the best replaces it above a margin. Acts only where no owner-ruled check acted; never checks or shrinks a nut-class wager.

Default OFF in source (read `=== true`). On live only by an option-switch row whose note cites this file and its sha256 (`authority: omahaCardImpact docs/horse-option-authority.d/omahaCardImpact.md sha256 <digest>`). The maintained rollback (switch row off, about 30 s) applies if harm is established.

## Harm trial admission

- Question: With omahaCardImpact on, do Horses lose to other Horses, or (watched, but far too few hands to answer) lose chips against people, compared with the same hands played without it, counted from the first turn or river decision it changes in the hand to the end of the hand with the all-in luck removed; or do they lose by having it taken away? This is in practice a check on Horse-only hands with people watched. It can only answer that one side is harmful or that no harm was seen down to a stated size. It cannot pass the option.
- Direction: turn_off
- Streets: turn, river
- Share: 5000
- Days: 42
- Extended caps: APPROVED
- Harm line: 3.0
- Cost cap: 10000
- Person sample: 300
- Horse sample: 50000
- False stops: 3.96% at worst, of 5,000 simulated trials of an option worth nothing at each of nine levels of traffic (2.1% to 4.0%): 600, 1,200 and 2,400 Horse-only changed hands a day (half the measured rate, the measured rate, twice it) with 9, 28 or 44 with a person. The whole rule together: harm on both sides of both grounds, the split and the cost cap (1.5% to 2.1% of it), looked at after every hand, on the recorded first changes of this option with their real stakes (sim4.py). An independent simulation gives 4.0%, and 4.7% with the hands of one person clustered
- Can see: A "no harm seen" for hands with people means only that nothing larger than about 55 bb a hand was there, and is never quoted without that size. Horse-only changed hands measured on the live counters, table games only, Lightning taken out: 1,250 changed decisions a day Dec 20 to 24 (1,158 to 1,334; 784 to 973 Dec 13 to 19), about 1,150 hands at 0.92 hands a decision. Against people almost nothing. With 9 changed hands a day (Dec 12 to 21; the 30-day mean was 44) the harm rule catches 20 bb of harm per changed hand in 10% of trials, 10 bb in 2%, 5 bb in 1%; at 28 or 44 a day 11%, 3%, 1% to 2%. Among Horses at 1,200 a day, with 9 a day with a person: 5 bb always (median day 9), 3 bb in 97% (day 17), 10 bb always (day 4); at 600 a day 5 bb in 99% (day 18) and 3 bb in 44%. The people sample is full after 11 days at 28 a day and 7 days at 44, and that ends the trial: 5 bb among Horses at 1,200 a day is then caught in 71% and 20%, 10 bb always
- Declared changes: check>bet, check>allin, bet>check, bet>bet, bet>allin, allin>check, allin>bet, stackoff
- Off state: without the option a Horse keeps the check or the bet size the rest of the Omaha brain chose, which is how every Horse played before 2026-11-15; no other option, card, chip or clock changes, and half of all hands still play as today
- Exposure: with 9 changed hands with a person a day, 4 to 5 are treated: 7 chips a day for each big blind of harm (mean big blind 1.6 chips), 70 at 10 bb, 150 at 20 bb; with 44 a day five times that. The trial ends, without a verdict, when the treated hands are 10,000 chips behind the others. When it ends there the loss is usually within about 1,000 chips of the cap, in rare cases about 15,000 behind. At 20 bb of harm the mean loss of a whole trial is about 4,700 chips and 13% to 16% of trials reach the cap. Horse-only hands move chips between Horses only
- Rollback: one call, no deploy, no gate, by anyone: SELECT public.fn_ca_horse_option_trial_stop(trial_id, 'why', 'who'). Every hand is played as today again within about 30 seconds (two minutes at most if deliveries stop). Switching the option in any way ends the trial too. The automatic checks run every five minutes, harm first and expiry next. If one of them runs into the statement timeout it is written down and the next ones still run, but those later ones are then no longer held by that timeout: they are bounded only by how little they read

## The owner's orders it rests on (verbatim)

- 2026-11-15 12:06: "BRO YOU HAVE THESE BUILT, THEY NEED TO BE IMPLIMENTED AND TURNED ON... THEY CAN BE TESTED IN REAL TIME AGAINST THE HUMANS AND YOU CAN RUN ANY AND ALL TESTS IN THE BACKGROUND AND MAKE CHANGES AND CORRECTIONS AS WE FIND THEM... WE HAVE TO GET THE CHANGES AND CORRECTIONS LIVE NOW WITH AN MUCH EARILER CUT OVER FOR PLO AND HOLDEM"
- 2026-11-15 12:10: "NO YOU NEED TO LAUNCH EVERYTHING EVERY SINGLE THING WE IMPROVED AND BUILT AND TALKED ABOUT... GET IT ALL LAUNCHED AS SOON AS POSSIBLE FOR PLO AND HOLDEM, EVEN IF IT TAKES A COUPLE MORE HOURS TO GET IT DONE, IT HAS TO BE ALL TOGETHER, ACTIVATED, THEN WE CAN DO REAL TIME TESTING AGAINST HUMANS AND INSIDE YOUR TEST ARENA"

## Recorded hands and rulings it answers

59517323, 59521326 (owner 2026-11-15 11:41)

## Receipts

omaha_card_impact_changed, \_defence_check, \_press_bet, \_freeroll_pot

A receipt describes the final action (2026-11-15 follow-up): a verdict a later rule can still overturn is proposed and settled when the decision is final; its receipt fires when the final action is the verdict, and its `_vetoed` twin fires when a later rule replaced it. Vetoed twins: omaha_card_impact_defence_check_vetoed, omaha_card_impact_press_bet_vetoed, omaha_card_impact_freeroll_pot_vetoed, omaha_card_impact_resized_vetoed (omaha_card_impact_changed fires only with a verdict that stood).

omaha_card_impact_paired_board_press_withheld: on a paired turn or river board, with less than a full house, against measured postflop value leaders, the comparison creates no bet and makes none bigger.

omaha_owner_approved_bet_kept: the comparison proposed another size for a bet the owner rules had let through, and an owner-ruled check rule, the made-hand defence or the street plan refuses that size; the bet stands at the size it had (beside omaha_owner_ruled_check_kept and omaha_nut_class_wager_kept).

## Tests

HorseOmahaCardImpact.test.ts, HorseOmahaStrategyPrecedence.test.ts (all pass on the PLO strategy head; server tsc 0).

## Evidence rows

- Mechanism, scope, visibility (receipts in HorseDataLedger.ts), tests: MET.
- Option unset or false: decisions identical to the base (decision digest pin, plo4/plo5 x dev/horse, 150 pairs, seed 5560001: every option false at 55260db1f62 equals a5935a1a61e unset on all four cells).
- Value, continuation, reach: NOT MET. No evaluation was run (evaluation NOT RUN); a live read is owed after the release.

## Limits

Keeps its own opponent-range sampler (not unified with omahaFacingBetEv: known duplication, follow-up). Multiway, flop and facing-bet decisions are outside. Turn cost 35-50 ms measured by the builder under load.

## Replay

Machine-read (README.md, "The Replay row"); a run row is written by the scorer and copied unedited.

- Replay: NOT RUN (as of 2026-11-19 no replay of this option on real audited decisions, off against on, scored by server/scripts/audited-decision-replay.ts with --row, is recorded for it)
