# satelliteContextReadsThePlanThePoolFundsNow: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its grade needs hands whose record carries the provisional stage, which exists only from the release that carries this pull request; bars are written and hashed before the first of those hands is read.

Built 2026-12-22 by PLO lead-24 worker satshort24 (branch `agent/plo-lead24/satellite-stage-before-entry-closes`) on the week's loss audit (lane `nlhtrnloss25/REPORT.md`, section 5) and the owner's order of 2026-12-21: the shorter Horse stacks must understand the value and position they are in.

## Why

From 2026-12-04 to 2026-12-22 9 AM Chicago, 95,291 of 115,333 satellite hands (83%, Horse-only included) were dealt with the stage `context_incomplete`: 94,317 before entry closed, 949 in the two minutes after it, 25 later, in all No Limit Hold'em and Omaha satellites. In every other format 907 of 827,928 hands (0.1%), 902 of them in the minutes of the hourly break. The reason is one missing input, `satellite_award_depth_unavailable`: the award plan is written when entry closes. Root cause: `docs/horse-root-causes.d/a-satellite-hand-had-no-stage-until-entry-closed.md`.

## What It Does

At the top of `HorseLogic.decide`, a satellite whose only gap is the award plan (or a pending rebuy answer) is read on `satelliteProvisional`, the plan the pool funds now (`satelliteContextOnTheCurrentPool`), for the whole decision and every street.

**What the stage says while entry is open, and why.** The seats are the ones the pool pays for today. Entries only add to the pool, so the final plan can give more and never fewer; players left is today's field. This is what the stage of every other tournament says while its entry is open. It does not say bubble or in the money, and the seat lock and the urgency of `satelliteRead` are off (`satelliteEntryStillOpen`): every new entry adds a player to outlast, so nobody can sit and wait for a seat yet. Once entry is closed and only the cached plan is late, the provisional plan is read with its real bubble.

Not touched: a complete satellite, a satellite with any other missing input, every other tournament, cash. The seat price of satellite all-ins (lane satshort24, its own pull request) still stands aside while entry, re-entry or rebuy is open; with both on it can also act in the first minutes after the close.

Receipts: `satellite_current_pool_context_seen` (occurrence counter).

## Prior anchor

- Baseline: the award materializer's own arithmetic on the pool so far and the ticket value frozen at the start; public facts only.
- Population weight: none.
- Own record: none.
- No unshown cards: no card is read.

## Evidence

Not graded.

## Replay

- Replay: NOT RUN (the grade replays the recorded provisional stage of real satellite hands, arms off / offf / on)

## Tests

`server/src/engine/aSatelliteHandIsNeverDealtWithoutAStage.law.test.ts` (a plan at every field size, the declared public stage, the missing input named, off unchanged, on complete with no bubble and no lock while entry is open).

## Off Status

- Off status: needs a test. Its grade needs hands whose record carries the provisional stage, which exist only from the release that carries the option; bars are hashed before the first of them is read.
