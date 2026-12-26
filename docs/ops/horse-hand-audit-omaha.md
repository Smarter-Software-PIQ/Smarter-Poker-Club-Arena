# Horse hand audit (PLO4 / PLO5): every Horse decision in hands with people

`scripts/ops/horse-hand-audit-omaha.mjs` grades every decision a Horse (`profiles.is_horse = true`) made on every street of
every PLO4 and PLO5 cash hand that had a real person in it, and reports where the Horses lose and win chips against people.
It is read-only and meant to run daily.

```
node scripts/ops/horse-hand-audit-omaha.mjs                      # last 24 hours, people-only, markdown tables
node scripts/ops/horse-hand-audit-omaha.mjs --since 2026-11-23T06:00:00Z --until 2026-11-24T06:00:00Z --csv out/
node scripts/ops/horse-hand-audit-omaha.mjs --since ... --until ... --split-at 2026-11-24T07:08:52Z   # exit 1 if a leak got worse
node scripts/ops/horse-hand-audit-omaha.mjs --save-json rows.json   # then --from-json rows.json to re-grade offline
```

Flags: `--since/--until` (default the last 24 h, at most 8 days), `--games plo4,plo5` (default) or any of `plo4,plo5,plo6`, `--people-only` (default) or `--all`,
`--split-at <ISO>`, `--min-hands <n>` (default 30), `--json`, `--csv <dir>` (decisions.csv, hands.csv, nodes.csv),
`--from-json <file>`, `--save-json <file>`, `--tables <file>`, `--tables-plo6 <file>`, `--sql`, `--supabase-workdir <dir>`.

Exit codes: **0** ok; **1** a HARD leak versus people (mistake type x street) is worse after `--split-at` than before
(at least 5 cases after, more than 5 bb/100 person-hands and 50% above the earlier window); **2** fewer hands than
`--min-hands`; **64** usage; **70** failure.

## Data and the shown-cards-only rule

- SELECTs through `supabase db query --linked`, each behind `SET TRANSACTION READ ONLY` and a 120 s statement timeout
  (the same route as `person-vs-horse-results.mjs`). Since 2026-11-26 each 6-hour chunk is read in keyset pages of at
  most 1,000 hands (`scripts/ops/horse-audit-paged-read.mjs`; a page that times out is asked again at half the size,
  down to 50), so `--all` over a day no longer runs one statement past the timeout (it failed with exit 70).
- **Hole cards leave the database only through the hand's showdown list**: the `hc` column is built by walking
  `hand_history.showdown` and reading `hole_cards -> user_id` only for entries whose `mucked` flag is false. Winner rows are
  selected without their hand cards. The parser checks the rule a second time (`shownCards`). A unit test fails the build if
  `hole_cards` is read anywhere else in the SQL or if a mucked player's cards are used.
- Consequence: a decision is graded exactly only when that Horse's cards were shown. Every fold, every uncontested bet and
  every mucked hand is graded at range level. No single fold can ever be called a mistake.
- **Opt-in `--horse-own-cards` (2026-12-01)**: a Horse decision whose cards were not shown (preflop folds included) is
  graded exactly with that Horse's OWN dealt cards (the private Horse dealt-cards table of migration 20261120014240, read
  through `scripts/ops/horse-audit-own-cards.mjs`: Horses only, `profiles.is_horse` re-joined, read-only route). The cards
  are the hero's cards in its own decision only; they never become shown cards, so no other seat is priced or given
  hindsight with them. Rows carry `cards_from` = `own` or `shown`. Law: `tests/horse-audit-own-cards-are-horses-only.law.test.ts`.
- Money per hand is recomputed from the action log (bet/raise/all-in are raise-to levels, calls and posts are increments,
  returns subtracted, antes dead, uncalled bets inferred and settled by pot_size). Never from `ca_hand_player_stat`.

## Tier A: exact (the Horse's cards were shown)

- Omaha-high evaluator (exactly two hole cards and three board cards), seeded Monte Carlo: a pool of random holdings per
  decision, each opponent's range a weighting of that pool, joint draws with card clashes redrawn, then a random runout.
- **Price after the flop (an estimate, no verdict).** Fold = 0. Call = R x equity x what the call can win - call. Check = R x equity x
  pot. Bets of 33/66/100% pot and the size taken, pot raise and the raise taken = fold rate x pot + the rest x (R x equity when called
  x final pot - chips added). R is assumed, never measured: flop 1.0 in and 0.9 out of position, turn 1.0 and 0.95, all in and river 1. An
  opponent's range is his latest informative action (`range-tables.json`). Exact since 2026-12-25: a call for less than the bet wins only what
  others put in up to the short stack, chips no opponent can match come back, rake and jackpot fee come off every pot after the flop
  (measured per stake on the audited hands). Fold rates are the measured all-fold rates of the audited hands.
- **Measured price (`horse-hand-audit-omaha-lib/judge.mjs`, `judge-tables.json`), not in use yet.** It replaces the estimate as soon as its
  tables may judge: ranges by a player's whole line and the size of the pot, from Horses' own dealt cards; equity brought to the equity
  the cards really held had; and the share of the pot a hand really gets back when betting is still to come.
  Version 2 (2026-12-26) adds the three things version 1's one reading showed wrong: the fold rate of a wager is measured on the
  Horses' own bets and raises (`folds`; no fold share, no price); a player who bet or raised his last chip has range cells of his own;
  and with a person in the pot the price has a line of its own, fitted from what Horses' actions got back and from no person's cards
  (`people`). It has NOT been read on new hands: its test (definition and bars hashed before the hands existed) reads Horse-only hands of
  Dec 26 to 28 once and hands with a person of Dec 26 to Jan 24 once. Until then its tables hold no postflop cell.
- **What it may say.** Each cell (a person in the pot or not, street, action) is judged by `horse-calibration-lib.mjs` on hands that
  are not in the fit: calibrated, biased or cannot be told. The report lists the cells. A verdict needs the taken action's cell
  and at least one other option to be calibrated (folding is worth 0 and needs none): MISTAKE when a judged option is better by
  more than the tolerance and by more than the two cells can hide; CORRECT when none is (`not_judged` names the options left
  out); else **CANNOT BE TOLD**: no cost, no leak, nothing for the replay scorer. A game without a measured judge (PLO6) gets no
  postflop verdict.
- **Today no cell may judge.** Checked once on hands outside the fit, version 1 of the measured price came out nearly right against Horses (calls 1 to 4 bb off
  in pots of 35 to 130 bb) and too low against people by 0.09 to 0.15 pot on calls: people bet with weaker hands. So `judges` is false, every decision
  after the flop reads CANNOT BE TOLD, and before the flop no cell is calibrated. Read prices as estimates; read results, node rates and
  owner-rule checks as before. `mayJudge` turns verdicts on when a new fit passes on hands nobody has read.
- The two-street columns (`verdict2` and the rest) are an estimate with no calibrated cell: they carry prices and no verdict.
- Preflop price: call = R x equity x pot after call - call with the assumed R of 0.9 in and 0.8 out of position and a
  linear width as the opponent's range; judged by the same rule.
- Refit and judge again: `horse-hand-audit-omaha-judge-fit.mjs` (`fit`, then `judge --write` on LATER hands; it refuses others).
- Tolerance: max(1 bb, 5% of the pot after the call).
- **HARD** mistakes lost against a passive or folding alternative (called too light, paid off, raise without price,
  non-nut turn/river raise, draw raised out of position, bluff without price, every preflop call/3-bet/4-bet/limp priced
  below fold or call) or are an in-position river check of a hand with at least 50% equity when called. **OPPORTUNITY**
  gaps (bets and raises not made) are an upper bound of the one-street model and are never added to chips lost.
- Hindsight equity against the opponents' actual shown hands is reported alongside, labelled hindsight.
- Owner-rule check "non-nut raise turn/river" (changed 2026-11-26): the test is the engine's own nut class
  (`nutClass` in `omaha.mjs`, a port of `omahaNutClassNow` / `omahaRiverRaiseLicense`, held to the engine by a test on
  400 seeded holdings): the exact nuts, or a full house or better no bigger full house beats (quads over it do not
  count), the nut flush on an unpaired board, the nut straight on an unpaired board with no possible flush. A raise
  with a nut-class hand that is not the exact nuts is counted apart ("Counted apart, not breaches"; `note`,
  `nut_class` in decisions.csv), not as a breach. Before, the audit asked for the exact nuts and so reported every top
  full house on a paired board the engine raises by decision.
- A raise or all-in over opponents who are all already all in is graded as a call: nobody can put in another chip and
  the rest comes back (it was priced as a raise against a caller).

## Tier B: range (cards not shown)

- Nodes: street x context (facing bet, facing raise, checked to or first) x position x size bucket x heads-up/multiway x
  facing a person or a Horse; preflop by raises faced.
- A node is never called an over-fold because its fold rate is above s/(1+s). Over-fold chips are estimated from what the
  bettors at that node actually hold when shown, measured in the window separately for person and Horse bettors (showdown
  bias corrected, shrunk toward the pooled table): the folded hands that would beat that range at the price. "Theoretical
  exploitability" (an any-two-cards bluff against the fold rate) is reported apart. No chip estimate on the flop (made-hand
  strength ignores draws); the turn estimate is rough.
- First-to-act nodes: bet frequency and how often a Horse bet took the pot at once against break-even.

- Since 2026-12-25 the over-fold chips are given on the river only, and only where the river call cell is calibrated for that field: the
  estimate compares a fold with a call at the price and charges nothing for the streets to come. Elsewhere the node says CANNOT BE TOLD.

## Tier C: results

Person and Horse net bb per hand, rake and BBJ, and the all-in luck adjustment where every live hand was shown and no one
acted after the last money went in before the river (exact runouts up to 1,200, else 1,500 seeded). Reported by person and
the person's preflop line, stake, day (America/Chicago), engine build and switch regime.

## Limits

Most Horse decisions are never shown; tier A is showdown-biased; preflop ranges are heuristic widths; the tables are refit
by `scripts/ops/omaha-facing-bet-range-fit.mjs` when it lands and the bundled copy should then follow it.

## PLO6 (six cards), since 2026-12-24

Until 2026-12-24 the audit took four or five hole cards only, so PLO6 hands were read by eye and never priced
(newaudit-plo, 2026-12-23: 307 hands of new players unpriced). `--games plo6` grades them. The default run is unchanged
(PLO4/PLO5, the base tables alone); PLO6 is graded only when it is named.

- **Evaluation.** The audit's evaluator already walks every two-card hand of a holding; six cards are 15 of them. Its
  ORDER of any two six-card hands is the engine's (`HorseEval.scoreOmahaHiPartial`), ties included, on 1,500 seeded flop,
  turn and river boards, so every sampled equity is an equity of the engine's own six-card evaluation.
- **Class codes.** Nut class (`omahaNutClassNow`), bigger full houses above (`omahaBoatsAbove`), the combo draw
  (`omahaComboDrawForRaise`) and the draw of the out-of-position raise rule (`omahaDrawRaiseBar`) agree with the engine on
  400 seeded six-card holdings each. The engine's draw-raise rule is a PLO4/PLO5 rule that reaches PLO6 only inside the
  PLO6 scope (`omahaStrategyInPlo6`, off): outside it the engine answers null for six cards. The audit still NAMES the
  owner-rule breach in a PLO6 hand; read such a row as "the PLO4/PLO5 rule would have stopped this raise", not as a rule
  the live PLO6 engine broke.
- **Exact enumeration on the river.** Against one opponent on a river board the sampled equity and the pool strength sit
  within four standard errors of the exact figure over all C(41,6) = 4,496,388 opponent holdings on 24 seeded rivers; the
  exact figure is the engine's six-card counter (`HorseOmahaFacingBetEv.countHoldingsWithout` inside
  `withSixCardCount`), itself checked against a plain walk over every holding.
- **Tables.** `scripts/ops/horse-hand-audit-omaha-lib/range-tables-plo6.json`: bettor and caller strength by street,
  line, size and field, fitted by `omaha-facing-bet-range-fit.mjs fit --games plo6` (the same code and the same scale
  as the PLO4/PLO5 tables; strength = share of SIX-card holdings that beat the hand) on every PLO6 cash hand kept from
  2026-11-05 to 2026-12-15 06:00Z (16,930 hands read, 13,368 used, shown cards only). It is merged into the base tables
  only for a run that names plo6, and the merge refuses a cell of another game or another strength scale. The engine
  never reads this file. Cells are thinner than the PLO4/PLO5 ones (a few hundred shown hands in the main cells, none
  for bets over 1.1 pot, which read their parent): a PLO6 price is coarser than a PLO4/PLO5 one.
- **Limits.** The realisation shares, the preflop widths and the mistake labels are the PLO4/PLO5 ones, unfitted for six
  cards. PLO6 equities run closer together than PLO4's, so a flop or turn verdict that rests on an assumed realisation
  share is weaker in PLO6. Treat river verdicts and known-card controls as the evidence and everything else as a lead.
  Tests: `tests/unit/horseHandAuditOmahaSixCards.test.ts`.
