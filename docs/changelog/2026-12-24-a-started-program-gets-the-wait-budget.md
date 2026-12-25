# A test that starts a program gives it time to start

2026-12-24. A required engine check failed on a pull request with no engine change: a test gave a command 5,000 ms, and starting it took 5,070 ms on a busy runner. The same trap was in 24 places in 11 test files. They now use the suite's shared wait budget, and a law fails on a new one. Tests only; nothing that ships changes.

Same day: the agent growth check failed for every pull request tested between 00:00 and 01:00 UTC. It counted its rake days back from today while the approval was 25 hours ago, so in that hour the "before approval" day was the approval day. The days are now read from the approval. Run at 00:14 UTC, the old form fails and the new one passes in UTC, Chicago and Tokyo time.
