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
- An opponent's range comes from his latest informative action: first wager (measured bettor table by game, street,
  line, size, heads-up/multiway), raise (raise cell), call of a first wager (caller table), call of a raise (his range
  truncated to the strongest share that continues against raises at the measured rate), no postflop action (a linear
  preflop width: the product of the measured frequencies of the preflop actions he took, ranked by a heuristic holding
  score). The measured tables are bundled (`horse-hand-audit-omaha-lib/range-tables.json`, version in the output).
- Options: fold = 0; call = R x equity x pot after call - call; check = R x equity x pot; bets of 33/66/100% pot and the
  size taken, pot raise and the raise taken = FE x pot + (1 - FE) x (R x equity when called x final pot - chips added).
  FE is the measured all-fold rate in the audited hands by game, street, size, heads-up/multiway and the field faced (a
  person among the responders or not, for grading only).
- Realisation R (assumed, one-street model): preflop 0.9 IP / 0.8 OOP, flop 1.0 / 0.9, turn 1.0 / 0.95, river 1.
- CORRECT when EV(best) - EV(taken) <= max(1 bb, 5% of the pot after the call); otherwise MISTAKE, cost = the gap.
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
