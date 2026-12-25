# A full-size tournament before every engine swap

On December 24 the 4 PM release made nearly every tournament hand start about 0.1 s late, and every gate passed.

**Why nothing noticed.** The Backup soak grades the wait between hands, but only cash hands: its copy cannot deal a tournament hand at all. Its seed leaves out the `accounting_` tables an entry fee needs, so every entry is refused, and its Data API lacks the `pgrst.db_pre_request` hook that names a tournament manager. And beside its own database a wasted round trip costs a few milliseconds, not 75.

**What changed.** `scripts/release/tournament-load/check.sh` plays one 621 Horse, 69 table event and its add-on break on the serving engine's image and on the candidate's, on one machine, from one frozen copy, with the 75 ms round trip put back in. `judge.mjs` compares them. `tournament-load-check.yml` runs it for every candidate, beside the release route, and writes `tournament-load/compared` on the commit.

**Proof.** Read on the real engines:

**TABLE**

**The switch.** `select-daily-engine.py` reads the answer. With `"slower": "refuse"` in `scripts/ci/tournament-load-policy.json` it passes over a build measured slower than the serving engine; with `"report"` it records the answer and ships as before. It lands on `report`: the first live answers come first. No answer and an answer it cannot read never refuse a build.
