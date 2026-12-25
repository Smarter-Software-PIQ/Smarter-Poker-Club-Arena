---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/unit/theGuardReplayCountsWhatAPreEmptedOptionHides.test.ts,
    tests/unit/theGuardReplayNeverPrintsAZeroItCannotReproduce.test.ts,
  ]
---

### The guard's self-check pooled every Omaha game into one row, so the games that reproduce were NOT JUDGEABLE with the one that does not (found and hardened 2026-12-25 by PLO lead-26 worker replay35)

- Symptom: after every input fix of Dec 25 (`the-replay-never-had-the-floor-limp-mark-or-the-decision-time.md`) PLO5 cash (excess +0.7% +/- 0.2, n 4,870) and PLO6 cash (+0.7% +/- 0.6, n 1,491) reproduce their own live arm, PLO4 cash (+2.8% +/- 0.3, n 5,338) and the PLO tournaments (+3.4% to +6.1%, n 329 to 1,142) do not, and the guard still printed NOT JUDGEABLE for every Omaha read: its cells sat at +2.0% to +2.4%.
- Cause: `self_check` in `scripts/ops/horse-option-guard-replay.py` keyed a cell by game FAMILY and street (`plo river`): PLO4, PLO5 and PLO6, cash and tournaments, were one row, and the verdict failed the whole row on the game that carries the excess. A second hole sat in the same rule: a cell was failed only when its standard error was "truthy", so a cell in which every node was wrong the same way (standard error 0) read as "no error known" and passed.
- Fix (tooling only; the bar is unchanged): a cell is game x format x street (`plo5 cash river`, `nlh trn flop`). It is JUDGEABLE only when all of these hold by the SAME bar (excess above 2% and more than 3 standard errors above 0 fails): the cell does not fail; its game and format over the streets the option acts in does not fail; its game and format over EVERY street does not fail (so a game that does not reproduce is never rescued by being cut into streets too small to fail); and that game and format has 30 live decisions in the option's streets (fewer is unknown, never a pass). Status PASS = every cell the option acts in is judged; PART = some are; FAIL / TOO FEW = none. In PART the figures, the changed counts, the pair counts and the receipt reconcile are those of the judged cells ALONE, the verdict reads `JUDGED: in <cells> ONLY; NOT JUDGEABLE in <cell> (<reason>)`, and the changed decisions left out are counted per cell (`changed_outside_the_judged_cells`). A standard error of 0 is a figure.
- What did not change: the 2% excess bar, the 3 standard errors, the 30-decision floor, the memory-arm rule, the solver-store rule and the receipt reconcile. A cell that does not reproduce stays NOT JUDGEABLE; nothing is pooled to rescue it. An option that acts only in a game that does not reproduce is NOT JUDGEABLE exactly as before (exit 75).
- Exit code: PASS and PART end 0 when the reconcile reproduces (a PART run's numbers are the judged cells' and its text names the cells left out); everything else ends 75 as before. A reader that takes exit 0 as "every game judged" must read `verdict.not_judgeable_cells`.
- HARDENING: `tests/unit/theGuardReplayCountsWhatAPreEmptedOptionHides.test.ts` plays a job with PLO5 cash that reproduces, PLO4 cash that does not and PLO4 tournaments with too few decisions through the real script: PLO5 is judged alone (4 changed of 9), the other two are named with their reasons, and the same job with the option acting only in PLO4 is NOT JUDGEABLE. It fails on the old code (`expected 'FAIL' to be 'PART'`). The script's selftest holds the rule's parts: a failing game beside a clean one, a failing game cut into four streets of 20 nodes (fails together), a thin game (unknown), and the standard-error-0 cell.
