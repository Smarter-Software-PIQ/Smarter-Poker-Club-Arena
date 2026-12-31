# lost-replies-name-their-kind

Open rows: 382011, 382833, 449411, 449869, 450381, 450417, 463795, 463821, 466062, 466673. None of their payloads has the kind.

Row 466673, 16 replies lost from 19:04:14Z to 19:05:14Z on 2026-12-31. Supabase edge logs, 19:03:30Z to 19:05:45Z:

- No 5xx answer.
- From 19:04:00Z to 19:05:00Z, 99% of 200 answers took 0.27 s or less at the gateway.
- Until 19:05:00Z the slow calls (over 1.4 s) were scheduled jobs and one shared hand write of 1.4 s.

So the replies were not lost to a slow database or a 5xx gateway answer. Edge logs may not hold requests the engine gave up on, so whether they were `deadline` or `network` is not known.

`promtool` 2.55.1, the version production runs: `tests/monitoring/database-replies-lost.test.yml` passes. With the old rule it fails on both descriptions.
