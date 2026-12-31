# A red workflow says why, and is paged (2026-12-31)

**What happened.** On the morning of December 31 main had seven red workflows (#15372).

- **Migration merge window**, 57 failures in a row since December 30, 5:36 PM Chicago.
  #15240 made a script import `scripts/ci/money-functions.json`. The missed-window watch
  checks out only `/scripts/ci/*.mjs`, so it stopped with `ERR_MODULE_NOT_FOUND` on every
  push, and a missed window could not be seen. The checkout now holds the JSON files too.
- **Applied Migrations Are Recorded** read two World Hub installs 26 and 30 minutes old as
  unrecorded. Their files landed within the hour, and the red stayed until the next of its
  two daily runs. It now gives the hour the hourly audit already gives.
- **Telemetry Exposure** was right: any account could read a cashout as somebody else
  (#15414).
- **Production Integrity Audit** was right: the private-record gateway was 51 hours behind
  main. Released through its documented route, run 52936081093.
- **CI on main**: the January clock replay, repaired by #15287, waits for a scheduled run.
- **Deploy Monitoring**: three alert rules wait for an engine that publishes their metrics.
- **Evening Release Plan** answered UNKNOWN at 3:18 AM: GitHub lists the first 300 changed
  files in path order, and a day of merges put 300 before `server/`. It now compares git's
  own name for the `server` folder at the two commits, which answers whatever the size.

**Why 57 failures reached nobody.** Three gaps in the detector:

1. It waited six hours, however often a workflow failed.
2. Its issue said how often and for how long, not which job, step or error. It was only an
   issue, and issues are not given to an agent as work; production alerts are.
3. A run that is `cancelled` is no verdict. "A red main is paged" was started 293 times by
   pushes in 41 hours and always ended early. It was not named, because its other event (a
   finished CI run) did answer. It was the only workflow on main in that state. The merge
   window's own scheduled runs were also always ended, before they had a job: the push
   runs that took their place did the work.

**Why the checkout law was green.** `a-sparse-checkout-holds-what-its-scripts-load`
skipped every checkout with a folder of its own (`path:`), which is what this job uses. It
was also not run for #15240: that changed a script, and nothing told the test selection
that this law reads scripts.

**What stops it returning.**

- Five failures in a row over an hour alarm at once. Each red carries its job, step and
  error line, and for an audit the command that asks it again.
- A workflow that keeps starting and never answers is `starved` and alarms like a failure.
  One that was only replaced, while another run finished the same jobs, does not.
- `pipeline-watch.mjs hourly` turns each into a `WorkflowRedOnMain` production alert in the
  same audit run, resolves it when the detector stops naming it, and raises it again a day
  after somebody closes it while it is still red.
- The detector reads eight workflows at a time. One by one took five of its six minutes, so
  it was close to being ended itself.
- The checkout law reads checkouts with a folder of their own, fails on the December 30
  rules, and is selected for a change to any script a sparse job runs. A second law had
  pinned the incomplete file list itself; it now pins the complete one.

Laws: `tests/a-red-workflow-says-why-and-is-paged.law.test.ts`,
`tests/a-sparse-checkout-holds-what-its-scripts-load.law.test.ts`.
