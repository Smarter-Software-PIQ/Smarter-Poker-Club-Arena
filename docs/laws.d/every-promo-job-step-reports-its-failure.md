# tests/every-promo-job-step-reports-its-failure.law.test.ts

Each step of the 15 minute promo job is broken on purpose and must raise its own incident while the job still finishes; a catch without a report fails the law (2026-12-25).
