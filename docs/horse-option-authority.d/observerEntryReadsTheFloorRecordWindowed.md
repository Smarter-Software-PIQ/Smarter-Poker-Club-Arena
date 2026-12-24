# observerEntryReadsTheFloorRecordWindowed: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded yet. Bars written and hashed before the code (lane folder `plo-lead16-01BNteGa/styleB24/BARS-B.md`, sha256 `ff36907a1809d6401b5aeaca9e0cafe97d5f8bdc6140fda2066d14ea3b0ea359`); measurement first (`plo-lead16-01BNteGa/styleB24/MEASURE.md`).

Built 2026-12-20 by PLO lead-24 worker styleB24 (branch `agent/plo-lead24/entry-reads-from-the-floor-record`). Half B of the lane's "one record on any worker" work; Half A is `styleEvidenceIsTheSameOnEveryWorker`.

## Why

Three opponent reads came from the deciding Horse's own per-worker observer entry (median 6 hands on the opponent, none for 12.6% of pairs on Dec 17). Root cause: `docs/horse-root-causes.d/the-observer-entry-reads-only-its-own-hands.md`. Measured on every floor hand Dec 4-20 (1,013,668 hands; each player once; held-out half): a floor-wide window beats today's entry read at predicting the player's next 20 opportunities for fold-vs-aggression (+3.2 SE; people +4.3 SE), vpip (+4.5 SE; people +3.7 SE) and the probe tally (+2.5 SE); no window beat today's read for pfr, threeBet, postflop aggression, fold to c-bet, fold to 3-bet, river reads, limp-reraise, fast call-down or flop stab.

## What It Does

ONLY WHILE SWITCHED ON (no ungated load; `EntryReadFloorArming` in `entryReadFloor.ts` arms the floor while the live switch says `on`, the boot peeks the switch through its own holder, an arming after READY seeds then (`entry_read_floor_armed_after_ready`) and until the seed finishes decisions read today's values (rule receipt `entry_floor_read_seeding`); switched away from `on` the floor is cleared). Each worker keeps an entry-read floor: every completed hand of the floor is filed once, keyed by its hand key (own tables and the mirror through the completed-hand learner; the boot seed reads the newest floor hands of the last 24 h, at most 60,000, within 60 s), as that hand's delta of six observer counters per player (hands, vpip, folds, facedAggr, ctBets, ctProbes) computed by the engine's own observer learning in a throwaway sandbox; kept: the newest 400 hands per player x game variant x format within 24 h.

With the option on, the observer read view lays each seated player's windows, as of the decision's own time, beside the decision's state (never added to the entry): `HorseMind.foldVsAggressionRate` reads the newest 100 floor hands within 24 h (same gates on the window's counts; no recency blend, the window is the recency; the pooled `postflopFoldRate` branch still wins when its option is on); the vpip rate of `bandFor` and `isLagBully` reads the same 100-hand window when it holds at least 8 hands (else today's); the probe discount's tally (six `probeAdjustedCounters` sites) reads the newest 400. Every other read is unchanged.

## How It Combines With styleEvidenceIsTheSameOnEveryWorker (Half A)

Independent: separate floor, separate arming, separate switch, no shared state. Half A changes only the style reads (postflop aggression, river size buckets, Horse reference); this option changes only the three reads above. Both off: today. Either on alone: that half. Both on: both, with no interaction (the read view lays the style maps and these windows side by side).

## Receipts

Per hand (decision record rule receipts): `entry_floor_read` (the windows were laid), `entry_floor_read_differs` (one of the three reads returned a value different from today's for a seated player: the guard's change marker), `entry_floor_read_seeding`. Counters (only while on): `entry_read_floor_seeded`, `entry_read_floor_seed_stopped_{budget,query,page}`, `entry_read_floor_armed_after_ready`, `entry_read_floor_learn_unavailable`, `entry_read_floor_read_unavailable`.

## Evidence

Not graded. Replay-only grade (an input option cannot be evaluated by the live shadow stage). Bars (BARS-B.md): B0 flag-off 0 differences and an off boot that reads nothing; B1 invariance law; B2 counted once, no double count; B3 as of the decision; B4 boot and memory; B5 cost; B6 prediction (each read's window beats today's read on hands from the window); B7 chips per game from the decision on, people-present line required; B8 receipts; B9 rules. Window: hands from 2026-12-21 00:00 Central (or this pull request's head commit time if later); at least 2 full Central days.

## Replay

- Replay: NOT RUN (not graded yet: the window opens 2026-12-21 00:00 Central; replay-only grade job in the lane folder `plo-lead16-01BNteGa/styleB24/job`)

## Tests

`server/src/engine/horseDecision/observerEntryReadsTheFloorRecordWindowed.law.test.ts` (bars B1-B5, the arming and a static check); `server/src/engine/horseDecision/AFixedLimitProbeSwitchIsLive.law.test.ts` lists the floor as a decision-worker caller of the observer learning.

## Grade

Replay-only (an input option cannot be evaluated by the live shadow stage). One grade on hands from 2026-12-21 00:00 Central, bars B0-B9 of BARS-B.md; job `plo-lead16-01BNteGa/styleB24/job`. Trials refuse the option (the read view takes it from the switch alone).

## Note 2026-12-21: The Opponent Memory Of The Pending Grade

Written by the PLO lane (lead-24 worker replayaudit24). It changes no verdict line above; the lead rules. The pending grade job replays with one pooled memory of every people hand in its OFF arm. This option replaces the deciding Horse's own thin view, so that OFF arm is not the production state the bars name. On seen hands (Dec 18 to 20 2026, 12,222 Horse decisions with a person dealt in, three seeds, majority) the option changes 32 decisions against the per-Horse view and 96 against the pooled memory, 9 in common. A grade on the pooled OFF arm judges mostly changes no live Horse would make. Record: `docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md`.

## Off Status

- Off status: booked 2026-12-29. styleB24/job2/RUN-GRADE.sh, tried weekly; realistic about 2027-01-28.
