# aTournamentBreakKeepsTheHorsesMemory: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261225134251_horse_option_register_a_tournament_break_keeps_the_horses_me`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/seat37/BARS.md`, sha256 `a8920c42290a08a7d0900955aac36efbee42e2c74db6ee598c8ec30a4826c92e`; `BARS-AMEND-1.md` says when each bar is read and changes none).

Built 2026-12-25 by PLO lead-26 worker seat37. Owner (2026-12-22): a Horse must never decide on less than it has seen of a player. Root cause and guards: `docs/horse-root-causes.d/a-tournament-break-emptied-a-horses-memory.md`.

## Why

When a tournament goes on a break while a hand is still being played, the level clock is paused and the hand's tournament context is incomplete. The observer context read that pause only for a satellite with no award depth, so in every other event the Horse decided the rest of the hand on an empty memory: no own view, no stored profiles, no winner reads. Dec 24 4:00 AM to Dec 25 7:00 AM Central: 2,116 such decisions, all tournaments, 1,957 stamped in minute 55 to 59; 286 of the continuity read's 308 C3 failures.

## What It Does

Tournaments, every game. An input-completeness option: it restores what the Horse already holds and prices nothing.

- On: the engine's main thread marks the snapshot of a Horse decision whose tournament issues include `level_timing_paused` (`breakKeepsMemory: true`). The observer context is then derived when the event is on break, the same cache generation saw the pause, the dealt ante rule agrees with the hand's public memory domain, no issue outside the public-memory list is present and the event has an MTT format contract. The key is the one the hand reads under a complete context.
- Off: nothing is marked; every request and decision is byte for byte as before.
- It reads the public tournament state of the hand only. It never reads who a player is.
- A wait-only state (`shadow`) changes nothing: the mark is made only when the delivered switch turns the option on.

## Receipts

`tournament_break_memory_marked` (the engine marked a decision's snapshot) and the per-hand rule receipt `tournament_break_memory_kept_decided` (the decision that read its memory through the mark; before none).

## What Was Measured Before The Bars (not the grade)

Five boots, Dec 24 4:00 AM to Dec 25 7:00 AM Central, read-only: `unknown_context` decisions 2,116 (minute 55-59 1,957, minute 00-04 109, other 50); C3 308 (286 unknown context, 21 cutoff, 1 Lightning unknown hand). Decisions it changes on a replay: not measurable from the stored records, which do not hold the snapshot; at most the decisions above, about 2,100 to 2,500 a day (the runtime counter `horse_observer_reads_unknown_context`).

## Bars (hashed before the option code)

B0 flag-off 0 differences of 34,254. B1 the context law. B2 the decision law through the real observer store. B3 cost: under 50 microseconds a derivation (measured 2.18) and at most 2x the complete-context derivation; the 2x line is NOT MET as written (measured 2.74x: a complete context skips every check of an incomplete snapshot; against the paused satellite path that is live today it is 0.99x), recorded in `seat37/BARS-NOTE-B3.md` for the lead's ruling. B4 the live readback on the first complete boot after it is on (unknown-context decisions in minute 55-59 at most 2% of tournament decisions of those minutes; C3 from them 0; the same view serial as the hand's earlier decision; no rise in fallback counters). B0 to B3 are the evidence for the switch; B4 failing switches it off the same day.

## Replay

- Replay: NOT RUN (an input completeness option: the replay harness holds no paused tournament clock; graded on its laws and flag-off, then read back live on its counters, bar B4)

## Tests

`server/src/engine/aTournamentBreakNeverEmptiesAHorsesMemory.law.test.ts` and the three break cases of `server/src/engine/TournamentBlindSnapshot.test.ts`.

## Off Status

- Off status: booked 2026-12-26. seat37/RUN-GRADE.sh: one build, one grade of B0 to B3 on the pinned tree; then the lead rules the switch and seat37/RUN-READBACK.sh reads B4 on the first complete boot after it.
