# tests/aQueuedCancelledCertificationNeverAlarms.law.test.ts

`scripts/ci/certification-failure-streak.mjs` treats a certificate job cancelled in its GitHub Actions concurrency queue before any step ran (`conclusion: 'cancelled'` with empty/unstarted `steps`) as not having run (`record: false`), and skips runs whose top-level `conclusion` is `'skipped'` without spending `MAX_JOB_READS`, while keeping mid-run cancellations and timeouts eligible to alarm on a failure streak.
