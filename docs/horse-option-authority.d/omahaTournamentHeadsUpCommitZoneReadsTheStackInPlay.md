# omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars (lane record `plo-lead16-01BNteGa/huopen28/BARS-OMAHA.md`, sha256 cd783a12a1d0) were hashed and countersigned on 2026-12-27 before any hand of the test window existed.

Built 2026-12-27 by PLO lane worker huopen2 (branch `agent/plo-lead28/omaha-hu-commit-zone-stack-in-play`) on lead-28's ruling, after the owner's order of the same day that the heads-up corrections apply to every game.

## Why

Heads-up the chips at stake are the smaller stack. Before the flop the Omaha decision asked the Horse's own stack four times: the all-in price's gate (the call must be 40% of the Horse's stack before it is priced) and the commitment zone's three shares. A covering Horse that opened and was re-raised by a short opponent was not priced and folded on the zone's fixed bar; the same Horse as the short stack was priced and called. Cause and size: `docs/horse-root-causes.d/the-omaha-commitment-zone-asked-the-horses-own-stack-heads-up.md`.

## What It Does

Scope (`HorseLogic.omahaHeadsUpCommitZoneStackInPlay`), public stacks only: Omaha high with four to six cards, a tournament, not a bomb pot, not an All-In-Or-Fold table, not a satellite, the tournament context trusted, exactly two players dealt in, the Horse covering. There:

- the all-in price (`HorseLogic` V38) is asked where the call is 40% of what is left of the stack in play (the opponent's whole stack less the Horse's own chips in this street), where it asked 40% of the Horse's own stack;
- the commitment zone (`HorsePreflop` V25) takes what a pot raise costs, what the call costs and what is already in as shares of the same figure.

The price, the zone's bar, the sizes and every later step are unchanged. It adds no bet: it can turn a fold into the price's call or the zone's pot re-raise, a pot re-raise into the price's call, and first in it can move a hand into the zone (raise or fold).

One owner per decision: where `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` is on and the Horse's own raise was re-raised, that price owns the node; the gate and the shares stay the Horse's own there and the answer is exactly that option's alone. Where that price stands aside, the zone's bar decides on the stack in play.

Receipts (occurrence counters): `omaha_tournament_hu_commit_zone_stack_in_play_seen`, `_entered`, `_continued`, `omaha_tournament_hu_price_gate_stack_in_play_seen`.

## Prior anchor

- Baseline: the decision without the option, kept wherever the scope does not hold.
- Population weight: none of its own. The price and the bar are the engine's.
- Own record: none of its own. The price reads what it read before.
- No unshown cards: only the deciding Horse's own cards.

## Evidence

Not graded. Hand history of 2026-11-14 to 2026-12-13 (actions and stacks): a covering Horse folded 47 of 59 re-raised opens at 8 to 14 big blinds in play, a short or level Horse 20 of 76. Whether the calls win is not proven; the bars are a result on real cards (the Horse's cards against the re-raiser's own dealt or shown cards), heads-up only, by game and depth, people apart.

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; the lane record `huopen28` holds the replays when they have run)

## Tests

`server/src/engine/anOmahaHeadsUpCommitZoneReadsTheStackInPlay.law.test.ts` (who holds the spare chips does not turn a continue into a fold, with its RED arm; one owner per decision; a satellite, a third player dealt in, All-In-Or-Fold, cash, level stacks and the Horse as the short stack decide as before; off equal to absent and to a truthy non-boolean; nobody's identity; the answer repeats) and `anOmahaHeadsUpCommitZoneReadsTheStackInPlayIsFast.law.test.ts` (cost).

## Off Status

- Off status: booked 2027-01-04. Built 2026-12-27; not proven on results. Its test is declared and countersigned (BARS-OMAHA, lead-28, 2026-12-27, sha256 cd783a12a1d0): hands dealt from 2026-12-28 00:00 Central with the option off, the first read at the END of 2027-01-04 00:00 Central if the minimums are met, then daily, the last at 2027-01-25 00:00 Central. Until a pass the option stays off.
