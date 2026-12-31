# holdemTournamentCoveringShoveIsAnAllIn: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261229194505_horse_option_register_covering_shove_is_an_all_in`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/cm-3334/BARS-D3.md`, sha256 `e835492b6f0b8c89c8c69e5071a0cab9f1e3f531aef981c301002feee587d89c`). Nothing here claims MET.

Built 2026-12-26 by lane lead-27 worker cm-3334. Root cause: `docs/horse-root-causes.d/a-covering-shove-was-read-as-a-four-bet-that-could-fold.md`.

## What It Does

No Limit Hold'em tournaments, preflop, two or more raises before the Horse, a hand below QQ+/AK, at most 40 big blinds effective against the deepest live opponent, over 20 against the last raiser. Where the decision handed to rule 4a of the premium rule is a raise to at least what every live opponent can reach:

- the Horse had already put money in by choice: the raise stands (receipt `holdem_covering_shove_stands_as_all_in`);
- he had not: he folds (receipt `holdem_cold_covering_shove_folds`).

Today both become a flat call. The commit door (`ServerTableEngineTurns`) reads the decision's own receipt and does not flat it again.

Unchanged: the dominated-hand fold, QQ+/AK, stacks over 40 bb, 20 bb or less, one raise, cash games, every other game and street. It reads no player and draws nothing at random. Off: identical.

## Prior anchor

- Baseline: the decision with the option off, kept wherever neither receipt fires.
- Population weight: none. The option reads no table and no record.
- Own record: none read.
- No unshown cards: the option reads the Horse's own hand, stacks and public action.

## Evidence

Not graded. From read hands (Nov 22 to Dec 21): 1,106 such all-ins became calls Dec 14 to 21, 21 of them with a person in the hand. The calls returned -0.24 +/- 0.62 bb over all, and -1.14 +/- 0.77 against real all-ins of the same class and depth.

The cold case (nothing put in by choice; n 185): the flat call returned -1.75 +/- 1.11 bb against a fold. The rule for it was fixed and hashed before it was measured: all-in only if its mean less 2 standard errors is above a fold. Real cold all-ins: +0.97 +/- 0.75 bb (n 224), so the answer is fold. Pairs alone were +2.10 +/- 1.07 (n 115): one subgroup, not used.

Not proven: that the all-in earns more than the call on fresh hands.

- Off status: booked 2027-01-10. Proposed booking under bars cm-3334/BARS-D3.md: hands dealt from 2026-12-27, 14 full days and 1,000 valued decisions, 200 of them cold, else a later day.

## Replay

- Replay: NOT RUN (no audited set of covering-shove-over-a-3-bet tournament decisions exists in the repo; graded on fresh hands under cm-3334/BARS-D3.md)

## Tests

`server/src/engine/aCoveringShoveIsAnAllIn.law.test.ts`.
