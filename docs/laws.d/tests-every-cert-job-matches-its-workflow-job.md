# Law: every CERT_JOB matches an actual job in its workflow

- Test: `tests/every-cert-job-matches-its-workflow-job.law.test.ts`
- Enforces: Every `CERT_JOB` env setting in `.github/workflows/*.yml` must match an actual job's effective display name (`job.name || jobId`) in that same workflow file, preventing concurrent-merge `CERT_JOB` drift collisions like `#15662` + `#15723`.
