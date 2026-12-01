# omahaFlopDrawRaiseRollIsPriced: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261201095124_horse_option_register_barrel_plan_roll_is_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaFlopDrawRaiseRollIsPriced`.

**Evidence NOT MET (2026-12-01, grading in progress).** Judged per game apart from omahaBarrelPlanRollIsPriced (the flop raise price it uses, omahaFlopRaiseIsPriced, is Evidence NOT MET in PLO4 and live only in PLO5). Do not switch it on while this line says NOT MET.

Built 2026-12-01 by PLO-OWNER lead-12 lane random (session 01BNteGY) on Dan's order of 2026-11-29 2:12 PM CST ("IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM"). Lane record: `plo-lead7-01TLQer8/l12-random/BUILD.md`.

## The Defect It Answers

Facing a wager on the flop, three sites decide a semi-bluff raise by a draw against a fixed frequency: the flop/turn raise table (HorseFlopTurnBluffRange.flopTurnRaiseProbability), the generic / V53 semi-bluff raise (bluffFreq x aggression x 0.5 x draw quality) and the V86 facing-bet nut combo-draw pump (a persona dial hashed on the spot). None compares the raise with the call. omahaFlopRaiseIsPriced (live in PLO5) re-prices a raise these sites make but never makes one a missed roll did not. Re-audit (lane random, 7 days, memory-on replay): the raise-table roll is reached 5.0 (PLO4) / 18.8 (PLO5) times a day with a person in the hand and about 1,000 / 430 Horse-only, and every roll that passed was then barred by the owner rule (omahaNoDrawRaiseOutOfPosition): 0 raises in 7 days; the other two sites raise 0 to 0.1 times a day with a person, about 8 Horse-only. The rolls decide almost nothing today; the option removes the draw so that what remains is a price.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), heads-up flop, facing a wager: at the three sites the roll is still drawn (the random stream stays aligned) but does not decide. The flop raise price (HorseOmahaFlopRaisePriced.omahaFlopRaisePrice: the bettor's flop range from his own shown record and people's measured non-value share, the Horse's two-card-runout equity against each strength bin, each raise size's equilibrium fold share, realization and rake) is computed once; the site raises, at the best-priced size, only where the best raise beats the best of the call and the fold by more than the equity estimate's error; otherwise it does not raise and the rest of the chain answers the bet. Unpriceable: no raise. The owner bar on draw raises (never out of position; in position only combo draws) runs after it at every site, unchanged. Deterministic (the sample's seed is the cards). Receipts `omaha_flop_draw_raise_roll_priced_<ft|semibluff|pump>_<raise|no_raise|unpriced>`.

## Tests

`HorseOmahaBarrelPlanRollIsPriced.law.test.ts` (raise or not does not depend on the seed at the real raise-roll nodes, fast and second look; mutation-checked), `anOmahaBarrelPlanRollIsPricedIsFast.law.test.ts`.

## Watch And Rollback

- Any option receipt outside the heads-up PLO4/PLO5 cash flop facing a wager, any raise out of position with a draw, any error or breaker trip: roll back.

## Prior anchor

- Baseline: equilibrium: each raise size's fold share X / (P + A + X).
- Population weight: PEOPLE-ONLY non-value share of the bettor's flop range (omahaFlopPeoplePriorShare).
- Own record: his own shown flop bets narrow his value region and move the share.
- No unshown cards. No identity input.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm D vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 1; unchanged 2696; unjudged 1; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm D vs off; replayed 2697 of 2697
- Note (2026-12-01): 1 node changed, unjudged; the evidence is the memory-on real-node replay (lane BUILD.md G4).
