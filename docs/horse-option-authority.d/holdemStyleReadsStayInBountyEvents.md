# holdemStyleReadsStayInBountyEvents: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; shadow cap). Registered by migration `20261210062150_horse_option_register_style_reads_stay_in_bounty_events`. **Evidence NOT MET**: its one pre-registered grade (2026-12-10) passed every safety bar but changed only 3 of 37,478 replayed bounty-event decisions and none against a person, so the reach bar (A2), the chip bar (A3) and the people bar (A5) could not be judged. This file does not authorize switching the option on.

Built 2026-12-10 by PLO lead-17 worker nlh-phase2 (branch `agent/plo-lead17/nlh-phase2`, grade commit `442255667bc`) on the owner's order of 2026-12-09 11:12 PM Chicago for a full audit of No Limit Hold'em tournaments.

## The Defect It Answers

`styleBountyContext` (HorseLogic.ts) switched every per-player style consumer off for the whole of every bounty, PKO and mystery-bounty event: 8,435 of people's 15,223 No Limit Hold'em tournament hands (55%) between Nov 20 and Dec 9. The reason written beside it, that a fold-more adjustment must not forfeit a bounty call, holds only on a decision that can win a bounty: an all-in opponent the Horse covers. Elsewhere in the event no bounty term replaces the read. The only unblock was bundled inside `holdemTournamentPostflopParityIsPriced`, an ungraded option that also carries turn and river pricing. Root cause: `docs/horse-root-causes.d/style-reads-stood-down-for-whole-bounty-events.md`.

## What It Does

Scope: No Limit Hold'em tournaments whose trusted context is a bounty event; every street. Code: `styleBountyStandsDown`, `styleBountyKnockoutLive`, `noteStyleReadKeptInBounty` in `server/src/engine/HorseLogic.ts`.

- The style reads `styleValueBettorNotManiac`, `styleTightReRaiserRespect`, `styleTightPlayerExploit`, `styleStealTightBlinds`, `styleFoldBluff`, `styleValueExtraction` and `styleBigBetHonesty` stay available in the event. Each still needs its own switch on and its own evidence standard on the actual opponent; this option adds no read of its own.
- They stand down only where the bounty arithmetic replaces them: an opponent still in the hand is all-in for an amount the Horse covers. There the knockout price decides (the V23/V37 knockout credit, the tournament all-in call price, the bounty overlay), as today.
- A bluff a read widens (`styleFoldBluff`, the tight-player checked-to bluff) is discounted when the opponent covers the Horse (`holdemTourneyBountyBluffDiscount`): he can win the Horse's bounty by calling.
- `styleRaiseRespect` and the river bluff-catch cap already priced the knockout credit in bounty events and are unchanged.
- Push/fold depth, Omaha and every non-bounty event are untouched. With the option off, `styleBountyStandsDown` is exactly `styleBountyContext`.

Pure: public seat state only; no identity; no random draw. Receipts: `holdem_style_read_kept_in_bounty_seen` (a gated read engaged in a bounty event because the option kept it) and, per hand, `holdem_style_read_kept_in_bounty_decided` (the action the decision left; added after the grade commit, telemetry only, the replay of the final commit is decision for decision the same).

## A Second Fault Fixed With It (No Option; Inside An OFF Option)

`holdemTournamentPostflopParityIsPriced` priced a turn call, and the small-bet protection, on `brainEquity ?? 0.5`, a made-hand category `?? 1` and wetness `?? 0.35` whenever `decidePostflop` had not captured the decision's own figures. The branch now declines to act without them (HorseLogic.holdemTournamentPostflopParity; `priceHoldemTourneyFacingBetTwoSided` returns null on the turn without a finite equity; `holdemTourneySmallBetRangeProtection` returns the decision untouched). That option is OFF and has never been on, so no live decision changes; the flag-off check is 0 differences.

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/nlh-phase2/`: `BARS-A.md` (sha256 `6b37f15643fabb6ef163db1893b12161705527eb0eeaf38bf3aba22554ea1ebd`, hashed before the run), `LOG.md`, `job/runs/gradeA-442255667b/` (`tree.txt`, `summary-keep.json`). Run 2026-12-10 00:20 Chicago: every recorded voluntary Horse decision with its own cards known in has_human No Limit Hold'em tournament hands, 2026-11-20 to 2026-12-09 Chicago, All-In-Or-Fold excluded; 37,478 decisions of bounty, PKO and mystery events (8,357 hands) and a control of 4,118 decisions of other events; production switch rows of 2026-12-10 05:18Z; seeds 1, 7, 42; opponent memory as of each decision. 41,596 nodes, 0 errors; the off arm reproduces the recorded action on 91.0%.

| bar                             | result                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| A1 safety                       | 0 arm-only errors; 0 changes in the control; 0 changes at 11,821 nodes with an all-in opponent the Horse covers. PASS |
| A2 reach (at least 100 changes) | 3 changes of 37,478 (0.008%); receipt on 108 bounty nodes and 0 control nodes. FAIL                                   |
| A3 chips, all graded changes    | n 2: +1.59 +/- 9.34 bb (n under 100). NOT JUDGED                                                                      |
| A4 fixed / newly wrong          | 1 / 1. PASS                                                                                                           |
| A5 people                       | n 0. THIN                                                                                                             |
| A6 formats                      | mystery n 1 (+10.9), PKO n 1 (-7.7), bounty n 0. THIN                                                                 |
| A7 kinds                        | facing a wager n 2; preflop 0 graded (1 raise re-sized, ungraded); betting 0. THIN                                    |
| A8 flag-off                     | see the PR                                                                                                            |
| A9 cost                         | replay median ON/OFF 0.90, p99 1.61; cost law ratio 1.04 / 0.97. PASS                                                 |

What the grade shows. With the option on the reads do run in bounty events: a style label is read at 11,081 of the 37,478 nodes against 561 with it off, value-bettor-not-maniac engages 192 times, the fold-rate bluff 35, tight re-raiser respect 44, tight opener respect 16, big-bet honesty 9, value extraction 4. They change almost no decision: 2 turn calls became folds (both against Horses) and one preflop raise changed size. The measured cost of the read being off is 0.04 bb per 100 bounty-event hands on 2 graded changes, which is nothing measurable. The defect is real in the code and worth nothing in chips at today's opponent records.

Limits. The recorded public node carries the bounty flags but not the bounty figures; the driver rebuilt the bounty share, pools and chest inventory per tournament from the tournament's final pools (head bounties per player not rebuilt). The replay's opponent memory is the public history from Nov 10; production's durable profiles are longer, so live engagement can be somewhat higher. No field stack vector or payouts at the node: pay-jump weighting was not exercised.

## Replay

- Replay: NOT RUN (no audited decision set holds bounty-event decisions with the bounty figures the live context has; the lane replay above is 37,478 recorded bounty-event nodes, option on against off, 3 changed, and 4,118 control nodes, 0 changed)

## Tests

`server/src/engine/aHoldemStyleReadsStayInBountyEvents.law.test.ts`: off, every gated read stands down in a bounty event; on, the read a regular event engages is engaged with its receipt, and a value bet against a calling station is the read-sized bet; an all-in opponent the Horse covers keeps the off decision (fails with the `styleBountyKnockoutLive` branch removed, proven); regular events and cash are untouched; with no style option on nothing changes; the parity pricing never prices on an assumed equity. `server/src/engine/aHoldemStyleReadsStayInBountyEventsIsFast.law.test.ts`: relative cost on decisions where a read is kept.

## Off Status

- Off status: dead. 4 changes in 60,007 bounty-event decisions over two counts (Dec 10 and Dec 25, 2026), none against a person.
