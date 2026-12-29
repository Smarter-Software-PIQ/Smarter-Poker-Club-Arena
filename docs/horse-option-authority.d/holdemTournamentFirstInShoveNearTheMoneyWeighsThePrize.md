# holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its declaration (`server/src/engine/horseOptions/declared/holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize.json`) and the register migration in this pull request. **Evidence NOT MET**: never graded. Its test is declared in the lane file `nashfin28/shove/BARS-NASHSHOVE.md` (hashed 2026-12-27 11:07 PM Chicago, before this code existed and before any hand of its window existed): hands dealt from 2026-12-28 00:00 Chicago, main read (in the money) at the first midnight from 2027-01-02 with 600 changed shoves; before the money judged apart. Until a read is MET the option stays OFF.

Built 2026-12-27 by PLO lead-28 worker nashfin28 (branch `agent/plo-lead28/first-in-shove-near-the-money-weighs-the-prize`) for fix-list item 1, on the owner's order that Horses preserve and protect their stack near the money. Standing rulings it keeps: no blanket rule (a price, not a list of hands), Horses are not made passive (the bar that failed the first build is kept unchanged, and before the money the option reads a third of the premium), identity never selects a strategy.

## Why

- The cause: `docs/horse-root-causes.d/the-payout-aware-first-in-shove-read-a-factor-twice-as-large-before-the-money.md`.
- `nashPushFoldIcm` (2026-11-15) was replayed on 13,674 real No Limit Hold'em tournament hands of 2026-12-04 to 2026-12-21 on bars hashed before the data. Its first-in shoves in the money met their lines (plain events: 1,588 changed, +3.99 +/- 1.62 hundredths of a percent of the prize pool, folding minus shoving; by what the stacks really won +6.15 +/- 1.62; 66% of today's shoves kept). Before the money it kept 58% (33% in plain events) against a bar of 60%.
- Read on the same hands after that result (a slice chosen after the data, so it proves nothing): with a third of the premium before the money the table keeps 71% of today's shoves there in plain events, and the folds that remain measured +34.87 +/- 9.81.
- Not shown: play against people (32 changed shoves of the old option had a person dealt in); the owner's wider band; what opponents do to a Horse that shoves less.

## What It Does

At the folded-to push/fold table (`HorseLogic`, CASE A open jam), in a No Limit Hold'em scheduled tournament with an ante, where a Horse with 15 big blinds or less is first in:

- `firstInShoveNearTheMoneyFactor` reads the Horse's own bubble factor (`payJumpBubbleFactor`, the whole stack at risk, the bust valued at the place it pays) where a pay jump is live: in the money, hand for hand, the feed's near-bubble flag, or players left at or under the larger of paid + 1 and 1.15 x paid.
- In the money the table reads that factor. Before the money it reads 1 + (factor - 1) / 3.
- The shove share is never above the chip table's share (the smaller of the two), so the same draw can only turn a shove into a fold. No second draw is made.
- Nothing else reads it: the call of an all in and a re-shove are the option-off decision, seed for seed.

Unchanged: satellites; All-In-Or-Fold; sit-and-gos and Spins; two or fewer players left; progressive and mystery knockout events; a stage record that is missing or not complete; stacks or prizes that cannot be read; tables without an ante; cash; Omaha; fixed limit.

Order: `nashPushFoldIcm`, `holdemTournamentAllInIsPricedOnOpponentPrizeEquity`, `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost`, `holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen`, `holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen` and `horsePreflopIsPricedNeverRolled` each own the shove where they are on; this option then reads nothing. After it: a fold it makes where the Horse covers a player whose knockout head it can win is still priced by `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` (ON), which may shove it back, so the head has one owner.

Receipts: `holdem_tournament_first_in_shove_near_the_money_priced_seen`, the per-hand rule receipt `holdem_tournament_first_in_shove_near_the_money_fold` where the chip table shoves the hand outright, and `holdem_tournament_first_in_shove_near_the_money_mixed_fold_seen` where the chip table itself mixes the hand (the fold may be this option's; a second draw to tell would be a new coin flip, which the draw census forbids).

## Prior anchor

- Baseline: the solved push/fold table at the Horse's bubble factor; no measured table of its own. The one third before the money is a stated constant (`FIRST_IN_SHOVE_PREMIUM_SHARE_BEFORE_THE_MONEY`), chosen on the Dec 4-21 hands and graded on later ones.
- Population weight: none. Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards.

## Evidence

Not graded. Seen-data work only (above); none of it is a grade of this build. People: a pass of its test shows prize money saved against Horses only; the switch also needs the worst case against people, a standing count from the first hour and the rollback rules of `nashfin28/shove/BARS-NASHSHOVE.md`.

## Replay

- Replay: NOT RUN (its changes on the lane's Dec 4-21 set are compared with the old option's shove changes by the lane's replay, recorded in the pull request; no audited-decision scorer row is part of its bars)

## Tests

`server/src/engine/aHoldemTournamentFirstInShoveNearTheMoneyWeighsThePrize.law.test.ts`: see `docs/laws.d/server-src-engine-aHoldemTournamentFirstInShoveNearTheMoneyWeighsThePrize.md`.

## Off Status

- Off status: booked 2026-12-27. Main read (in the money) at the first midnight from 2027-01-02 that holds 600 changed shoves (lane `nashfin28/shove/BARS-NASHSHOVE.md`); no ON row before then, and never on a decision another option already prices. Moved by one day on 2026-12-28 (the lane lead's ruling, before any hand of the window existed): the test reads hands dealt from 2026-12-29, every END is one day later, and only decisions whose live tournament context is on record count toward its bars. One scope clause is amended in a file of its own beside the bars.
