---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/a-guard-pull-can-be-bounded-above.law.test.ts]
---

### A Guard Pull Read Every Hand Up To Now, So A Look-Back Could Not Stop Before An Unread Window

- Symptom: on 2026-12-26 the lane needed a look-back replay over development hands (2026-11-22 to 2026-12-21) for 30 ON options that had never been measured. `scripts/ops/horse-option-guard-replay.sh --pull-only` took `--since` only: its history days, bet-read days, job hands, decision records, HUD hands, full hands and bounty events were all read from `--since` to the moment of the run. Run on Dec 26 it would have read the hands of Dec 22 to Dec 26, which belong to grading windows the lane had booked and may not read before each window's one grade. The look-back was not run.
- Why and how it got there: the guard was written (2026-12-10) as a tripwire that asks "what has this option done since it went on", where "to now" is the question. The same pull was then reused for look-backs and for the weekly all-options report without a second bound. The one bounded pull (a private copy in a worker's folder, 2026-12-21) read through `SET default_transaction_read_only`, which protects nothing (2026-12-25), and was deleted with its folder.
- Fix: `--until <ISO>` on `horse-option-guard-replay.sh`, handed through by `horse-live-options-replay.sh`. With it every read of `hand_history` carries `h.created_at < --until` (one shell variable, `$UB`, in all ten statements), the day lists and the weekly HUD list end on the last day before the instant, and a whole-day cache file is neither read nor written for the day the instant falls in. `--until` at or before `--since` is refused before any read. Without `--until` the script sends the statements it sent before.
- Guard: `tests/a-guard-pull-can-be-bounded-above.law.test.ts` runs the real script against a stub `psql` that records every statement: with `--until` every statement naming `hand_history` carries the bound and no later day is asked; a planted whole-day cache file for the instant's day is not used and not overwritten; a bad `--until` exits 64 with no read; and, in the source, every SQL string that names `hand_history` carries `$UB`, so a read added later cannot be left open above. On the script before the fix `--until` is an unknown argument (exit 64) and the first case fails.
- Gap (open): tables that hold no hand are read as they stand at the run, bounded or not: the switch rows, the published runtime settings, the engine boots, the stored opponent profiles, the solver store and the bounty events of the bounded hands' tournaments. A look-back therefore replays old hands with today's switch rows and today's stored profiles; the caller must say so.
- Gap (open): `--betread-every-hand <dir>` is an export made elsewhere; the pull does not bound it. A caller that bounds the pull must hand an export that ends at the same instant.
