# preflopRaiseReadsTheFloorRecordWindowed: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded yet. Bars written and hashed before the code (lane folder `plo-lead16-01BNteGa/readsB2-24/BARS-B2.md`, sha256 `4c4f7c5db1b7027e9d752db7326abee04334cd758caa03a151c4ea712d58a835`); measurement first (`plo-lead16-01BNteGa/readsB2-24/m1`).

Built 2026-12-20 by PLO lead-24 worker readsB2-24 (branch `agent/plo-lead24/raise-and-aggression-reads-from-the-floor-record`). Follows `observerEntryReadsTheFloorRecordWindowed` (#13810), whose entry-read floor it reuses.

## Why

The pfr rate `HorseMind.bandFor` and `isLagBully` read of an opponent came from the deciding Horse's own per-worker observer entry (median 6 hands on him, none for 12.6% of pairs on Dec 17). Root cause: `docs/horse-root-causes.d/the-preflop-raise-read-ran-on-the-deciding-horses-own-view.md`. Measured with the engine's own observer learning on every floor hand Dec 4 - Dec 20 1:00 PM Central (1,013,668 hands) and each read's real gates, opponents split in held-out halves by id, each counted once: the newest 400 floor hands within 24 h, used inside today's gate, beat today's read by +0.00302 +/- 0.00016 (n 507) and +0.00265 +/- 0.00016 (n 534) Brier per event (the same without the most frequent opponent; at isLagBully's 20-hand gate +0.00062 / +0.00061, both over 10 SE). People: +0.0015 +/- 0.0016 (20) and +0.0021 +/- 0.0023 (21), not significant. Postflop aggression was measured in the same run and showed no gain with its real gate (-0.00032 +/- 0.00013, -0.00005 +/- 0.00015), so it is not moved.

## What It Does

ONLY WHILE SWITCHED ON. It reuses #13810's entry-read floor (`horseDecision/entryReadFloor.ts`): one floor, one boot seed, one arming. The floor's per-hand delta now also carries the `pfr` counter (appended after #13810's six, computed in the same throwaway sandbox), and the floor is armed while either option says `on` (`workerRuntime.entryReadFloorArmedBy`, used by the job arming and the boot peek). With both options off nothing is filed, read or held (main exactly).

With the option on, the observer read view lays each seated player's pfr window (`HorseEntryReadFloor.pfrView`: the newest 400 floor hands within 24 h, as of the decision's own time) beside the decision's state in its own map (`floorPfrReads`), never added to the entry. `HorseMind.pfrRateOf`, the pfr rate of `bandFor` (the readStats branch, gate 8 hands on today's row) and `isLagBully` (gate 20 hands), is the window's when it holds at least 8 hands, else today's. Gates, thresholds and every other term unchanged.

## How It Combines With observerEntryReadsTheFloorRecordWindowed And Half A

Same floor, separate maps and switches: #13810's three reads act only when #13810 is on, this read only when this option is on. #13810 on and this off: #13810 exactly as before (its windows are the six-counter sums, law), plus one counter per kept hand in memory. This on and #13810 off: the floor is armed and only the pfr rate changes. Both on: both, independently. `styleEvidenceIsTheSameOnEveryWorker` (Half A) is independent (its own floor and arming).

## Receipts

Per hand (decision record rule receipts): `floor_pfr_read` (the windows were laid), `floor_pfr_read_differs` (the pfr rate returned for a seated player differed from today's: the change marker), `floor_pfr_read_seeding` (the floor was seeding; today's read). The floor's counters are #13810's (`entry_read_floor_*`).

## Evidence

Not graded. Bars (BARS-B2.md): B0 off changes nothing and loads nothing; B1 invariance; B2 counted once; B3 as of the decision; B4 memory and boot within #13810's limits; B5 cost; B6 prediction of the pfr read on the grade window; B7 chips per game from the changed decision on, people-present line required; B8 receipts; B9 rules; B10 simulated tight, aggressive and style-switching opponents (development league). Window: hands from 2026-12-22 00:00 Central (or the graded commit's time if later); no hand dealt before it enters; at least 2 full Central days.

## Replay

- Replay: NOT RUN (not graded yet: the window opens 2026-12-22 00:00 Central; replay-only grade job in the lane folder `plo-lead16-01BNteGa/readsB2-24/job`; the memory-on replay lays the pfr windows on an arm with the option on via `--entry-floor`)

## Tests

`server/src/engine/horseDecision/preflopRaiseReadsTheFloorRecordWindowed.law.test.ts` (bars B0-B5, the arming and a static check); `server/src/engine/everyOpponentReadSaysWhereItsRecordComesFrom.law.test.ts` (every opponent read in HorseMind says where its record comes from); `server/src/engine/horseDecision/observerEntryReadsTheFloorRecordWindowed.law.test.ts` unchanged and passing.

## Grade

Replay-only for the chips (an input option cannot be evaluated by the live shadow stage). One grade on hands from 2026-12-22 00:00 Central, bars B0-B10 of BARS-B2.md; job `plo-lead16-01BNteGa/readsB2-24/job`. Trials refuse the option (the read view takes it from the switch alone).

## Note 2026-12-21: The Opponent Memory Of The Pending Grade

Written by the PLO lane (lead-24 worker replayaudit24). It changes no verdict line above; the lead rules. The pending grade job replays with one pooled memory of every people hand in its OFF arm. This option replaces the deciding Horse's own thin view, so that OFF arm is not the production state the bars name. On seen hands (Dec 18 to 20 2026, 12,222 Horse decisions with a person dealt in, three seeds, majority) the option changes 16 decisions against the per-Horse view and 26 against the pooled memory, 2 in common. A grade on the pooled OFF arm judges mostly changes no live Horse would make. Record: `docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md`.

## Off Status

- Off status: booked 2026-12-29. readsB2-24/job2/RUN-GRADE.sh, tried weekly; realistic about 2027-01-22.
