# The opponent-memory read judges each game on its own, and two overlapping hands are not a lost memory (2026-12-23)

PLO lead-25 worker memory27. Reads only: no Horse decision changes, no migration, no option.

## What was asked

Owner, Dec 23: make sure the Horses' memory is working in Hold'em cash, tournaments, PLO4, PLO5 and PLO6.

## What was found in the standing read

- The daily continuity read's zero-tolerance check (a hand count that falls inside one view) read clean on a quiet first hour and would have read ACT on every cash boot of the day: PLO4 cash 90 of 14,934 same-view reads in the 4 PM boot's first hour, Hold'em cash 48 of 16,266, Hold'em tournaments 0 of 6,787. All 90 are between two hands of one Lightning pool that overlapped in time. Nothing was lost: the record holds no instant per decision, so the order of two overlapping hands' reads is not known from it.
- The read is one figure for the floor. PLO5 and PLO6 are 2.7% of a boot's decisions: either could hold nothing and the floor figure would move by a point.

## What changed

- `scripts/ops/horse-opponent-memory-continuity.mjs`: a fall between two hands that overlap in time is counted apart (`falls_in_view_in_flight`, largest size printed). Every other fall inside one view is ACT as before.
- New `scripts/ops/horse-opponent-memory-by-game.mjs --since <boot ISO>`: per game and format, from the stored decision record alone (counts only): empty reads, no resident view, no count stored, nothing held, no platform record, thin against the platform. Exit 0 PASS, 10 WATCH, 11 ACT, 14 too few.
- Tests: `tests/unit/theOpponentMemoryContinuityRead.test.ts` (case D), `tests/unit/theOpponentMemoryByGameRead.test.ts`; the reader list of `tests/every-horse-decision-keeps-its-record.law.test.ts`.

## Measured, boot of Dec 23 4:00 PM Central, six hours (382,972 decisions)

| Game                | Decisions | Hands held on an opponent (quartiles) | Empty reads | Thin against the platform |
| ------------------- | --------- | ------------------------------------- | ----------- | ------------------------- |
| Hold'em cash        | 48,838    | 4 / 12 / 27                           | 0.87%       | 43.2%                     |
| Hold'em tournaments | 268,298   | 2 / 7 / 15                            | 3.87%       | 60.1%                     |
| PLO4 cash           | 49,174    | 5 / 14 / 30                           | 0.71%       | 38.9%                     |
| PLO4 tournaments    | 6,318     | 1 / 4 / 9                             | 5.70%       | 73.8%                     |
| PLO5 cash           | 4,196     | 9 / 25 / 51                           | 0.60%       | 24.5%                     |
| PLO5 tournaments    | 836       | 5 / 10 / 16                           | 1.79%       | 49.0%                     |
| PLO6 cash           | 5,049     | 8 / 18 / 37                           | 0.73%       | no lifetime profile       |

"Thin" is a read where the Horse's own view held under 10 hands of a player the platform's lifetime profile held 100 or more on. It is the gap `horseHoldsOneMemoryOfAnOpponent` (default OFF, graded Dec 26) and the shared-read consumers close; this change only measures it.

## Runbook

Once a day, for the last complete boot: `node scripts/ops/horse-opponent-memory-by-game.mjs --since <boot ISO>` beside the continuity read. From the day the one-memory option is on: add `--max-thin 0.10`.
