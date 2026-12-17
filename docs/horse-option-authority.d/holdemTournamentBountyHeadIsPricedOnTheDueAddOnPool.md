# holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261214040406_horse_option_register_holdem_bounty_head_due_add_on_pool`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any replay (lane record `plo-lead16-01BNteGa/bounty3/BARS.md`, sha256 `d78e40e11147d07e...`, amendment 1 `97dd6a8d58d0...`), on hands dealt from 2026-12-14 00:00 Chicago; one grade runs once from `bounty3/job/grade.sh`, no earlier than 2026-12-16. Nothing here claims MET.

Built 2026-12-13 by lane lead-20 worker bounty3 (branch `agent/plo-lead20/bounty3`), the successor of `holdemTournamentBountyHeadIsPricedOnTheCommittedPool` (#13367, graded NOT MET; merged OFF 2026-12-14). #13367's committed-pool function (`HorseTournamentCommittedPool.ts`, `TournamentBrainContext.committedPrizePoolOfRow`, the context field `committedPrizePoolCents`) is used unchanged; #13367 has since merged OFF with its own option, which this option yields to where it is on.

## What It Does

No Limit Hold'em tournaments with a live bounty (PKO, flat knockout, mystery bounty while its bounty period is active; never a satellite), preflop. Where the Horse covers an all-in player, the cash his knockout pays now (PKO half the head, flat the whole head, mystery the mean unopened chest) joins the all-in call price in chips; a chip-only chart's fold (the Nash caller table, the big blind's chart against a small-blind jam, the open-jam chart) becomes a call or a first-in jam only where min(chip EV, 0) + head EV > 0. Three changes from #13367:

1. **The add-ons the seated field is due.** A chip is priced at (pricing prize pool + bounty money still in play) / (chips in play + the due add-ons' chips). The pricing prize pool (`HorseTournamentDueAddOns.ts`, computed into the context as `dueAddOnPricingPoolCents` / `dueAddOnChips` by `TournamentBrainContext.dueAddOnPricingOfRow`) is #13367's committed-pool rule with the add-on count raised by the add-ons the entries still seated are due under the event's own terms (the add-on is offered, its period not over, the pool not final, the entry has not taken it), counted at the MEASURED add-on rate of the event class (`HorseTournamentDueAddOns.data.ts`, from `server/scripts/holdem-tournament-add-on-rate-fit/fit.sql`: add-on periods Nov 29 to Dec 13 Chicago, each player once, 30% cap; free-buy 0.896, paid 0.732). One rate for every entry: nothing reads who a player is (CLAUDE.md 10.5). Measured before Dec 14: Horses take the add-on at 0.90 in free-buy events and 0.73 to 0.76 in paid events, so "every seated Horse adds on" is not what is live; people's cells hold 1 to 13 players each. **A derived figure for Horse pricing only: never credited, never paid, never written; no payout reads it.**
2. **A free-buy rebuy takes no fee.** The database sets the recovery fee ratio to 0 for a Midway free-buy format (`fn_ca_process_tournament_chip_purchase_money_v1`, `fn_ca_tournament_charge_split`, `fn_ca_midway_free_buy_format`); the context's purchase quote reads no unit and fell back to a 10% ratio. The pricing figure's quote takes no fee there (`isMidwayFreeBuyFormat`, the quote option `freeBuyTakesNoFeeWhereTheDatabaseTakesNone`). The context's shared `rebuyPrizeContributionCents` (read live by the tournament utility arbiter) is NOT changed: that would change live decisions with this option off.
3. **A re-jam is read from its measured range.** Where a head is priced, a re-jam or a jam over a 3-bet in the pot is read from the measured re-jam range (`HorseHoldemTournamentRejamRange` data, precomputed cells: each player once, 10-player cells, 30% cap, moved by the re-jammer's own re-raise record past 2 standard errors), never the generic widths; where no cell is measured, the generic widths. This can turn a call into a fold; the receipt names it.

## Interaction

Where `holdemTournamentAllInPriceCountsTheBounty` (#13363, merged OFF), `holdemTournamentBountyHeadIsPricedOnTheCommittedPool` (#13367, merged OFF; its predecessor), `holdemTournamentShortStackAndBountyIsPriced` or `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` is on, that option owns the bounty term and this one does nothing (never both).

## Prior anchor

- Baseline: the engine's existing chip price and charts; the option adds the cash a knockout pays and the measured re-jam range in covering bounty spots only.
- Population weight: the add-on rate table (each player once, a cell needs 20 players and no player over 30%; a refused cell reads its free-buy / paid group; a refused group forecasts nothing) and the existing measured re-jam table (each player once, 10 players, 30% cap).
- Own record: the re-jammer's own re-raise record moves the re-jam range only past 2 standard errors (the existing table's rule). No other opponent record.
- No unshown cards: public tournament figures and the deciding Horse's own cards against class ranges only.

## Evidence

Not graded. Bars (`bounty3/BARS.md`): B0 flag-off 0 differences; B1 arithmetic and pool tests; B2 scope; B3 changed calls and first-in jams positive by 2 SE overall, with a person and without the most frequent person (grade window from Dec 14 00:00 Chicago); B4 no added call below the bounty-adjusted price by more than 2 SE of its measured-range equity; B5 prize equity no proven loss; B6 an audited slice of bounty-event covering decisions built from Dec 6-13 hands (`bounty3/AUDIT-METHOD.md`, frozen before any replay); B7 cost; B8 engine head / true head median 0.90 to 1.10 and 90th percentile at most 1.25 by event class.

## Replay

- Replay: NOT RUN (no audited set of bounty-event covering decisions with the pricing figures exists in the repo; the lane's B6 slice is built from Dec 6-13 hands by `bounty3/AUDIT-METHOD.md` and scored once inside the grade)

## Tests

`server/src/engine/aHoldemTournamentBountyHeadIsPricedOnTheDueAddOnPool.law.test.ts` (34 tests): the head in chips against an independent hand calculation; the due add-ons and the pricing pool; the Midway free-buy fee mirror and the pricing quote; #13367's committed-pool cases; registration; through `HorseLogic.decide`: a lone jam changes only fold to call, a re-jam call is priced on the measured range and every change is named, a first-in lone jam never reads the re-jam range, nothing changes without cover, in a regular event, a satellite, a mystery event before its bounty period or a cash game, the verdict is the same on every seed, the bundle option owns the term where it is on, the predecessor `holdemTournamentAllInPriceCountsTheBounty` (#13363, merged OFF) owns the head where it is on (this option stands down; never both), and so does `holdemTournamentBountyHeadIsPricedOnTheCommittedPool` (#13367, merged OFF), cost at most 1.5x.
