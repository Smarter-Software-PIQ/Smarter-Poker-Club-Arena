# tests/every-cert-job-matches-its-workflow-job.law.test.ts

Every `.github/workflows/*.yml` step that sets `CERT_JOB` must match its enclosing job's `name` (or job key) so `post-release-certification` never collides on a shared streak row.
