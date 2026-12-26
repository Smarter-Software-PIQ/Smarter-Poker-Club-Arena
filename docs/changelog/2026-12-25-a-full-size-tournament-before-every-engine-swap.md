# A full-size tournament before every engine swap

On December 24 the 4 PM release made nearly every tournament hand start about 0.1 s late, and every gate passed.

**Why nothing noticed.** The Backup soak grades the wait between hands, but only cash hands: its copy cannot deal a tournament hand at all. Its seed leaves out the `accounting_` tables an entry fee needs, so every entry is refused, and its Data API lacks the `pgrst.db_pre_request` hook that names a tournament manager. And beside its own database a wasted round trip costs a few milliseconds, not 75.

**What changed.** `scripts/release/tournament-load/check.sh` plays one 621 Horse, 69 table event and its add-on break on the serving engine's image and on the candidate's, on one machine, from one frozen copy, with the 75 ms round trip put back in. `judge.mjs` compares them. `tournament-load-check.yml` runs it for every candidate, beside the release route, and writes `tournament-load/compared` on the commit.

**Proof.** Read on the real engines:

| Engine                                               | Typical delay | p95    | Add-on served in | Missed   | Answer                          |
| ---------------------------------------------------- | ------------- | ------ | ---------------- | -------- | ------------------------------- |
| Before the regression, `60dd4f51`                    | 1 ms          | 4 ms   | 23.6 s           | 0 of 619 | serving engine                  |
| With the regression, `916cc552` (last before #14350) | 87 ms         | 102 ms | 26.1 s           | 0 of 621 | **slower**, twice (87 ms again) |
| Fixed, `f65b8de1` (#14350)                           | 0 ms          | 3 ms   | 27.1 s           | 0 of 619 | as fast                         |

Runs 51862497128 and 51862540917, from main on GitHub's runner. The first runs from main could not tell: production's money tables refuse a replica-mode load on a Supabase database (#14478).

**The switch.** `select-daily-engine.py` reads the answer. With `"slower": "refuse"` in `scripts/ci/tournament-load-policy.json` it passes over a build measured slower than the serving engine; with `"report"` it records the answer and ships as before. It landed on `report` and went to `refuse` the same day, after three real candidates were answered correctly (runs 51864123652, 51867674021 and 51867677033, all as fast). No answer and an answer it cannot read never refuse a build.

**No certified build is skipped in a busy hour.** GitHub keeps only the newest waiting run of a queue and cancels the rest, and one was cancelled within an hour of this landing. Each run now looks first for the certified build the next cutoff would take and plays it if it has no answer against the engine now serving, whichever build started the run.

**What it does not see.** The copy's database is on the same machine, so its add-on break is far quicker than production's. Only an engine that makes the break slower than the serving engine does is caught, not one that is slow against a busy production database.
