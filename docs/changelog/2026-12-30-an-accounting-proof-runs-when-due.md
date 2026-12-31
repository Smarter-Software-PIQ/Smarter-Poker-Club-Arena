# An accounting proof runs when the change can break it

Lane: ci-and-agent-tooling. Incident: accounting-runs-whole.

## What Was Slow Or Wrong

At 6:05 PM Chicago all 178 machines were busy and 591 jobs waited. The PostgreSQL accounting proofs held 48 machines
and 76 more of their jobs were queued. Over 16 green pull requests that day, ten shards cost 136 machine minutes each.

## Why It Broke

`changes.outputs.accounting` was one yes or no for 266 independent proofs. One touched input, or any migration, ran all
of them on all ten machines. The classifier knew which files the job reads, but not which proof reads them.

## What Changed

- `scripts/ci/accounting-suites.mjs` reads each proof: what its step starts, what those scripts import, start or open,
  the fixture folders and migrations they ask for, and the database objects they mention. No list is kept by hand.
- The job starts only shards with a proof that is due, and each step on them is left out only when the plan named that
  exact step. The shell of the steps does this; no step, command or condition changed.
- Proofs that hand each other a file or an outcome run together.
- Anything unreadable, shared or unknown runs all 266, as before.

Over the last 60 merges that ran the job, replayed: 140 machine minutes each before, 73 after (setup included). The
plan adds 15 to 20 seconds to `What changed` for a change that reaches accounting.

## What Stops It Coming Back

`tests/an-accounting-proof-runs-when-the-change-can-break-it.law.test.ts`. The replay behind it took every recorded
failure of the job it could read in 30 days. The five it would not have started were not caused by their pull request:
a Docker registry refusal, a statement timeout, a load test over its time budget, and one proof already failing on
unrelated branches the same evening (twice). All 266 still run on main on every scheduled run of `ci.yml`, and a red one
raises `MainIsRed`.
