# The Main Thread Does No Work It Throws Away (2026-12-22)

**Symptom.** Every night around 21:00 Chicago the engine's one main thread runs
out of room. At 21:12 on December 22 it used 96% of its core, a loop turn took
about 110 ms, and a typical tournament hand started 1.2 s late. The evenings of
December 20 and 21 show the same loop delay at the same volume (about 900 hands
in five minutes). Below 600 hands in five minutes the delay is flat.

**Measured cause.** A 30 second production CPU profile (run 51244825347, build
`5392efd5`, 22:20, thread 36% busy) has no single hot function. It does name
three pieces of work whose result nobody used:

| Work                                                                                                  | Before                         | After    |
| ----------------------------------------------------------------------------------------------------- | ------------------------------ | -------- |
| Metrics scrape: sorted each series' samples four times for percentiles the text format does not carry | 259 ms per scrape in one block | 1.8 ms   |
| Option-switch configuration: parsed again by about ten gates on every Horse answer                    | 3.3 ms per answer              | 0.008 ms |
| Lightning presence: a report for every tournament seat, though a tournament table anchors no Cluster  | grows with the field           | none     |

The first two are a synthetic benchmark (150 histograms of 4,000 samples, 400
switched options), CPU time per call; production holds fewer full series.

**Nothing decides differently.** The scrape prints the same text. A new
configuration is a new object, so it is parsed again. Who is dealt into a
Lightning hand is the same: only device classes of players who cannot be dealt
are no longer listed.

**Not claimed.** This lowers the load; whether the 21:00 peak now fits on one
thread is measured on the next peak, from `poker_event_loop_delay_recent_p95_ms`
and `ca_hand_gap_watch_history`.

Law: `server/src/theMainThreadDoesNoDiscardedWork.law.test.ts`.

**Found on the way, not changed here.** `ownPublicHistoryIsAsOfItsRead` is read
on the main thread (`ownPublicHistoryAsOfReadGate`) but is missing from
`OPTION_TRIAL_REFUSED` and from `fn_ca_horse_option_trial_refused()`. The law
that should name it, `aTrialArmAndShareAreFixedAndCapped`, does not see it
because a line break sits between the closing bracket and the name. That gate
runs once per delivery, so it keeps its original text here. The Horse option
lane owns the fix: both lists, and the law's pattern.
