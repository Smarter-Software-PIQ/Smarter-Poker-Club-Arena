# holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261218151321_horse_option_register_knockout_head_exact_jam_by_role`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/bounty4/BARS.md`, sha256 `32549b2133cef1fb...`), on hands dealt from 2026-12-19 00:00 Chicago; one grade runs once from `bounty4/job/grade.sh`, no earlier than 2026-12-23. Nothing here claims MET.

Built 2026-12-18 by lane lead-23 worker bounty4 (branch `agent/plo-lead23/bounty4`), the successor of `holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool` (#13386, graded once 2026-12-18: NOT MET on B4, 14 of 144 added lone-jam calls below the measured price by more than 2 standard errors, and on B7b, a decision time ratio of 1.875). The diagnosis is the lane record `bounty4/WHY.md` and `docs/horse-root-causes.d/the-bounty-call-read-a-weak-re-jam-table-and-a-noisy-draw.md`.

## What It Does

No Limit Hold'em tournaments with a live bounty (PKO, flat knockout, mystery bounty while its bounty period is active; never a satellite), preflop, where the Horse covers an all-in player who carries a head. Pricing corrections only: there is no rule about re-jams, about who the jammer is, or about any class of call.

1. **The head is exact.** Head in chips = the cash the knockout pays now (PKO half the head, flat the whole head, mystery the mean unopened chest) / (the regular pool per final chip + the bounty money in play now / the chips in play now). The bounty money is not spread over chips that do not exist yet. The regular pool per final chip (`HorseHoldemTournamentExactHead.finalPoolCentsPerChip`, computed into the context as `finalPoolCentsPerChip` by `TournamentBrainContext.finalPoolPerChipOfRow`) is the committed-pool rule (`HorseTournamentCommittedPool`, unchanged) at the purchases taken, with the add-on count raised, while the add-on is offered and not over, to the measured final add-ons per entry-or-rebuy of the event class (`HorseTournamentFinalAddOnShare.data.ts`: each event once, 8 events, 30% cap, else the free-buy / paid group, else no forecast and no head), over the chips those purchases put in play. A derived pricing figure: never credited, never paid.
2. **The jammer is read from the measured range of his role.** A lone all-in player is classed by public actions as a first-in jam (no call before it; by depth and players still to act behind him), a re-jam over one raise (by depth) or a jam over a 3-bet (by depth), and read from `HorseHoldemTournamentJamByRole.data.ts`: the composition by hand class of every jam of that cell with known cards, each player once, 20 players, 30% cap, else the role pooled, else the option does nothing at that node. One table for every jammer; his own record is not read.
3. **One range in the pot: no draw.** The Horse's equity is the stored class-table equity of its hand class against that cell (card removal left out, as the lane's measurement leaves it out), with its standard error (player bootstrap). A fold becomes a call only where the price holds at that equity less 2 standard errors. With players still to act, the over-call case is one seeded draw, run only where the verdict depends on it. With more than one player already in the pot, the option-off scenarios are kept exactly as drawn (no second draw, no table read) and the exact heads of the covered all-in players are added, each weighted by the Horse's equity in its scenario, as #13386 did.
4. **The option only adds.** A call, raise or jam the option-off price or chart makes stands unchanged. A chip-only chart's fold changes only where min(chip EV, 0) + head EV > 0.
5. **First-in jams** are priced as #13386 prices them (Nash first-caller ranges, the class table) with the exact head; the caller thresholds of a table cell are read once and kept (the same range, value for value).

## Interaction

Where `holdemTournamentShortStackAndBountyIsPriced` or `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` is on, that option owns the bounty term and this one does nothing. Where this option is on, its three predecessors (`holdemTournamentAllInPriceCountsTheBounty`, `holdemTournamentBountyHeadIsPricedOnTheCommittedPool`, `holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool`) are read as off (never both). Each predecessor under its own switch, with this option off, decides exactly as before. Rides on `holdemTournamentAllInCallIsPriced`.

## Prior anchor

- Baseline: the engine's existing chip price and charts; the option adds the cash a knockout pays in covering bounty spots and prices the fold of a lone jam against the measured jam of his role.
- Population weight: the jam table (each player once; a cell needs 20 players and no player over 30% of its jams; a refused cell reads the role pooled; hands 2026-12-06 to 2026-12-18, before the grade window) and the final add-on share table (each event once, 8 events, 30% cap; add-on periods 2026-11-29 to 2026-12-18). The jam table is every jammer pooled, about 95% of them Horses: it is who the Horse faces in these events and what the lane's bar measures; a people-only cell holds too few players. Stated as an open gap in the root-cause section; the table must be re-measured when a Hold'em tournament jam option is switched on.
- Own record: none read (the predecessor moved the re-jam range by the re-jammer's own record; this option does not).
- No unshown cards: at a decision the engine reads public tournament figures, public actions and the deciding Horse's own cards against a class table. The jam table was FITTED from known cards (a Horse's dealt cards, a person's cards only when shown) and holds shares and equities only.

## Evidence

Not graded. Bars (`bounty4/BARS.md`): bounty3's bars unchanged (B0 flag-off 0 differences; B1 arithmetic; B2 scope; B3a/B3b changed calls and first-in jams positive by 2 SE overall, with a person and without the most frequent person; B3c model-valued calls with players behind not below zero; B3d direction; B4 no added lone-jam call below the bounty-adjusted price by more than 2 SE of its measured-range equity, judged by the lane's frozen Dec 6-13 measurement, not by the table the engine reads; B5 prize equity; B6 the frozen audited slice; B7 cost, ratio median at most 1.5; B8 engine head / true head median 0.90 to 1.10) plus B0b (the predecessor under its own switch is identical on 15,590 recorded nodes) and B9 (no draw in a lone-jam price; no added call where the engine's equity exceeds the measured equity by more than 2 SE). Development figures on the SEEN window (not a grade) are in the lane record `bounty4/LOG.md`.

## Replay

- Replay: NOT RUN (no audited set of bounty-event covering decisions with the pricing figures exists in the repo; the lane's B6 slice is replayed once inside the grade)

## Tests

`server/src/engine/aHoldemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole.law.test.ts` (28 tests): the head in chips against an independent hand calculation; the regular pool per final chip on event terms and from the event row; the rules of both measured tables; the kept caller thresholds give the same range; registration; through `HorseLogic.decide`: the equity priced against a lone first-in jam is the measured cell's lower bound on every seed, a re-jam reads the re-jam cell, two all-in players keep the option-off scenarios with the heads added, nothing the option-off decision does is taken away, nothing changes without cover, without a readable pool figure, in a regular event, a satellite, a mystery event before its bounty period or a cash game, the first-in jam, the verdict is the same on every seed, the bundle option owns the term where it is on, this option owns the head over its predecessors, the predecessor runs nothing of it, and the cost law (at most 1.5 times the option-off decision).

## Off Status

- Off status: booked 2026-12-23. bounty4/RUN-GRADE.sh; started by the lead 2026-12-23 9:40 PM Central.
