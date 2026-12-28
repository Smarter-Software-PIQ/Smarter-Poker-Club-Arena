# omahaTournamentFacingBetPriceReadsTheBettor: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-27 by PLO lane worker bettor28 for lead-28 (branch `agent/plo-lead28/bettor-read`), design option 2 of hupost28. Its bars (`BARS-BETTORREAD.md`, sha256 `bca8bab4068c1b2912efa6ad3d83e924f9d4e05b47bf7e9b814f3675894049c6`) were hashed on 2026-12-27 at 11:14 PM Central, before any replay of the option and before any hand of its window was dealt, and countersigned by lead-28.

## Why

In a PLO4/PLO5 tournament the facing-bet value rule prices a call against a value region and a non-value share from one fixed table for every bettor. Every read of the bettor was written for cash and says "not a tournament". One player bet big in a quarter of his heads-up Sit & Go hands and the Horses folded 156 times in 204 on a price that knew nothing of him.

## What It Does

PLO4 and PLO5 tournaments, turn and river, a heads-up pot, the Horse facing a wager over 70% of the pot or an all-in: the value rule's value region and non-value share are this bettor's (`HorseOmahaTournamentBettorRead.ts`).

- How often he makes the street's first wager (`<street>.betCk`, or `<street>.barrel` when he was the aggressor before) over people's measured rate, bounded one half to two. The extra bets of a frequent bettor are split half non-value, half thinner value. A raise has no measured people's rate and is not read this way.
- What he showed after his bets of the street (`sd.strong.<street>`) beside people's measured strong share, with weight shown / (shown + 8); as it grows it overrides the frequency.
- The shown-hand bias: a called river bet must show, so river hands are used as they are; a turn bet is seen only as the showdown hand and never when it folded the caller, so a turn shown hand counts half; uncalled bets weigh nothing.
- Both ways: a call can become a fold and a fold a call. Never a raise.
- It stands aside (the price before) with no HUD packet, no record of the bettor, a record that says nothing, in cash, PLO6, Hi-Lo, Hold'em, on the flop, multiway, against smaller wagers and first to act.

Receipts: `omaha_tournament_bettor_read_seen` (occurrence counter), `omaha_tournament_bettor_read_changed` (per hand, the change). An error inside the read is reported as `HorseLogic.omahaTournamentFacingBetPriceReadsTheBettor`.

## Prior anchor

- Baseline: the value rule's verdict without the read (the decision with the option off).
- Population weight: people's measured rates of the same statistics (the PLO4/PLO5 cash people cells of `HorseOmahaObservedManiacBet.ts`); with no record of the bettor the read returns nothing.
- Own record: the bettor's lifetime public record, shared by every Horse, as delivered in the decision's HUD packet. Delivered to PLO4 and PLO5 tournament decisions while this option has a switch row (`HUD_OMAHA_TOURNAMENT_CONSUMERS`, since 2026-12-28); before that the option was inert. With no row nothing is delivered.
- No unshown cards: the record learns only hands shown at showdown.

## Evidence

Not graded. Development replays, the record built as of each hand from every earlier hand of the set and installed on both arms, production's switch rows of 2026-12-27, opponent memory off, draws 1/7/42. One player's 787 heads-up PLO4 Sit & Go hands, the 287 turn and river decisions facing a wager: the read acted at 134 (99 of the 102 big wagers), changed 1: a call that became a fold (63551628; the real call lost). The 14-day heads-up Omaha set, 406 turn and river decisions facing a wager (360 in tournaments): the read acted at 166, changed 2: that same call to fold and one fold to call against a person with four hands on record (63228666). Cash 0. With the packet attached and the option off, 0 of 4,631 decisions of that set differ from no packet (3,934 in tournaments, every street).

## Replay

- Replay: NOT RUN (no graded replay; the development replays above are development data, not evidence of value)

## Tests

`server/src/engine/anOmahaTournamentFacingBetPriceReadsTheBettor.law.test.ts` (both ways on two recorded nodes; no record, an empty record, another family's record and the option off are the decision before; the arithmetic; cost).

## Off Status

- Off status: booked 2027-01-02. Its test is declared and countersigned (BARS-BETTORREAD, lead-28, 2026-12-27): the window opens with hands dealt from 2026-12-28 00:00 Central, the first read is at the end of the fifth day if the minimums are met (150 changed decisions against Horses), then daily, the last at the end of the twenty-first day. It goes ON only on a pass, and it acts only once the lifetime record is delivered to Omaha tournament decisions.
