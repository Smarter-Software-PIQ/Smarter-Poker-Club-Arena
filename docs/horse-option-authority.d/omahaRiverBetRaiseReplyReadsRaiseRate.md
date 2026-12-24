# omahaRiverBetRaiseReplyReadsRaiseRate: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`). **Evidence NOT MET: not graded yet.** Bars written and
hashed before any option code (lane `plo-lead16-01BNteGa/leaks27/BARS.md`, sha256
`d9ba3153f90bb6c661eff6bcb97de1a15251f5c631d5790e6c0bc9f3bcbabcfb`), one amendment (the weight) hashed before the pin and
before any window hand existed (`BARS-AMENDMENT-1.md`, sha256
`1f27e03aab28793b65d5958300a64fe521726c810ad7ecb59fc2ff8474dc1b0a`). Grade window: hands dealt from the first 00:00 Chicago
after the pin (lane `leaks27/job/WINDOW`). This file does not switch anything on.

Built 2026-12-23 by the PLO / NLH strategy lane, lead-25 worker leaks27, on the owner's orders: 2026-11-17 (verbatim)
"there should not be any blanket rules ... they must all be done by math, gto, players hand or preceived range of hands as
well as the opponents range of hand, equity, EV etc."; 2026-12-22 (verbatim) "HE HAS SAID THAT TO ME AND I'VE TOLD YOU THAT
WAS A LEAK BEFORE" (a leak measured against one kind of play is never parked for size).

## The Defect It Answers

On the river a Horse folded to a raise of its own small bet with one price for every raiser, or by a plan fixed at bet
time; the raiser's own raise rate was not an input. Root cause:
`docs/horse-root-causes.d/a-river-fold-to-a-raise-never-read-the-raisers-raise-rate.md`.

## What It Does

PLO4/PLO5 cash (tables and Lightning), one board, high only, no bomb pot, pot limit; heads-up; the RIVER only; the Horse
made the river's first wager under 40% of the pot; the other player raised once; the call does not commit the whole stack;
every rule's answer is a fold. `HorseOmahaRiverBetRaiseReply.ts`:

- rho = (raises + 30 x population rate) / (faced + 30) from the decision HUD cell `r.rBet.s`; read one standard error low.
- Stand down: no packet, no row, no faced bet, or a rate not above the population's. The fold stands unpriced.
- Otherwise q = 1 - (1 - q_base) x population / narrow, priced by the engine's exact river facing-bet verdict (holdings
  counted, pot, call, rake; no runout and no realization factor on the river).
- What the record adds carries the call: the price at his rate, less what the same price finds at the population rate when
  that is positive, must beat the verdict's margin. Fold to call only.
- It is the last answer of both decision routes, so a fold a refused raise has just become is asked too.

Untouched: the flop and the turn (a law holds that), first wagers of 40% of the pot or more, whole-stack calls, multiway
pots, PLO6, hold'em, tournaments, bomb pots, every raiser whose record is not above the population rate, and the Horse's
own choice to bet or check (the option runs only on a fold already decided). No person/Horse input, no account, no name,
no random draw.

## Prior anchor

- Baseline: the population rate of the cell (`opponent_hud_profiles` row `*`, by stake band; 0.06 PLO4, 0.08 PLO5 on Dec 23 2026) and the river verdict's own non-value share of a raise (0.08). At the population rate the price is the price the
  rules already used.
- Population weight: 30 faced bets. It is the weight fitted on how people differ on the flop (95% 16-70, 114 people) and on
  the turn (14-80); the river's own fit is 12 with an interval of 4 to 120 that contains it. The statistic's stored weight
  (352 to 400) is fitted over every profile, nearly all Horses; with it the option changed no development fold.
- Own record: the raiser's blended lifetime and recent counts of the cell, read one standard error low.
- No unshown cards: the option reads the public state, the decision HUD packet and the deciding Horse's own cards.

## Evidence

Development data only (in sample, not the grade): hands with a person dealt in, PLO4/PLO5 cash, heads-up, Sep 20 - Dec 23 2026. A person's shown hand is compared by its strength on its own board, never by cards moved to another board.

- The leak (definitions hashed before the run): against raisers with 10% or more raises in 30 or more faced small river
  bets, 35 folds of 39 replies; a call was worth +70.6 bb a fold (two-way bootstrap 95% +9.4 to +129.9), both halves of
  the folds and of the shown hands above zero. The shown raising hands (10) are ONE player's; the folds are two players'.
- The control: folds to Horse raisers (cards known) were right, -57.1 bb a fold (n 21); the method read -39.2 there.
- Everyone else: -6.6 bb (-34.1 to +25.1, n 24 folds, 15 raisers).
- The built option on the same hands (the engine's own step, the decision record of Dec 23): 14 of 59 folds to people
  change (13 against the one frequent raiser at q 0.35 to 0.40, 1 against a second person), 0 of 21 folds to Horse raisers
  are priced, 0 changes outside the node. In-sample reading of the changed folds: +89.1 bb (+22.2 to +160.7).
- 0 of 1,950 Horse records with the river cell are above the population rate with weight 30.
- Today one player supplies nearly all of the gain. By the lane's second bars amendment (hashed 2026-12-23, before the
  pin and before any window hand) the grade asks two things of that: without the largest contributor the changed
  decisions must not lose (not below 0 by more than one standard error; under 10 such changes it is reported, not
  judged), and his own changed folds must be positive in both halves of the window by time.

## Replay

- Replay: NOT RUN (not graded: the grade window opens at the first 00:00 Chicago after the pin; the lane's leaks27/RUN-GRADE.sh runs it once)

## Tests

`server/src/engine/aRiverFoldToARaiseOfASmallBetReadsTheRaisersRaiseRate.law.test.ts`,
`server/src/engine/aRiverBetRaiseReplyIsFast.law.test.ts`.

## Watch And Rollback

- Any receipt of the option outside PLO4/PLO5 cash heads-up river, any raise, whole-stack call or call to fold change, any
  change against a raiser whose record is not above the population rate: roll back.
- `node scripts/ops/horse-option-switch.mjs set omahaRiverBetRaiseReplyReadsRaiseRate off --rollback --reason <text> --authority <ref> --changed-by <actor>`. Off is the base brain.

## Off Status

- Off status: booked 2027-02-15. leaks27/RUN-GRADE.sh: one build, one grade, on the hands of its window after the pin, on its hashed bars.
