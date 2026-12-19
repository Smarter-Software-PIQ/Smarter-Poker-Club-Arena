# 2026-12-18: the chip-dump detector reads the chips that went in

`detect_chip_dump_v1` could not flag anything. It counted a pair only where
`hand_history.players[].chips_invested > 0`, and the engine does not write that
key. It reported `hands_scanned: 0` on a green run, and re-read 24 hours of hands
every 30 minutes until its own 30 s timeout cancelled it (the 22:00 to 00:00 UTC
runs on December 18 all failed that way).

## What an action amount means

Read from `HandController.performAction`, `postBlinds` and `returnUncalledBet`:
`bet`, `raise` and `all_in` record the player's total for the street; `call`,
blinds, posts and straddles record the chips added; dead money and antes are in
the pot but not in the street's level; `return` is the uncalled part handed back.

Checked on production, read-only:

| Check                                                       | Result           |
| ----------------------------------------------------------- | ---------------- |
| Reading equals `pot_size`, every cash hand of 25 hours      | 11,911 of 11,911 |
| Same, sampled cash and tournament hands                     | 3,029 of 3,029   |
| Same, bomb pots                                             | 81 of 81         |
| Reading equals `ca_hand_facts.invested`                     | 711 of 711       |
| Summing every amount as an increment (the tempting reading) | 2,162 of 3,029   |

## What changed

Migration `20261219001932`. `detect_chip_dump_v2` reads only cash hands stored
since its mark into two hourly rollups, then answers for the window from them.
A half hour is a few hundred hands; the whole 25 hours above took 2.6 s once. One
run reads at most 10,000 and the next takes the rest; the function's own limit
comes down from 30 s to 10 s.
It nets both directions, so two regulars trading pots are not a transfer (the old
loss ratio was always 100%). It always returns the scanned count. It refuses, and
keeps its mark, when it scanned hands and found no chips or when fewer than half
add up to their own pot. `detect_chip_dump_v1` keeps its signature and answers
from v2 until the workers build that calls it is replaced.

Tournament hands are not read: a tournament stack is not chips anyone can cash.

## Review only

The function writes nothing but its own rollup. It does not add a `chip_dump`
type to `anti_cheat_flags`, because an open row of that type already ends a
Bankroll Challenge entry and refuses promo chips before anybody reviews it
(`bankroll_challenge_has_chip_dumping`). The type was never in the table's CHECK,
so the workers route's insert would have been refused too. The route files
`collusion`, the type the operator review queue uses for a chip-dump pair.

## What it would flag

The 24 hours to 18:10 Chicago on December 18: 11,354 single-winner cash hands,
1,811 directed pairs that met at least five times, and none over the bar (30
hands, 80% one way, 5,000 chips or 100 big blinds). The most lopsided pair over
30 hands was 76% one way, between two Horses. No pair is left out by identity:
the function names Horses as data, and the workers route files every pair over
the bar alike (CLAUDE.md 10.5; `horses-are-players-in-every-detector.law.test.ts`
in that repository). The staff queue already marks a Horse when it is read.

Pinned by `tests/chip-dump-reads-the-chips-that-went-in.law.test.ts` (real
PostgreSQL; its first test installs the retired body and shows it blind).
