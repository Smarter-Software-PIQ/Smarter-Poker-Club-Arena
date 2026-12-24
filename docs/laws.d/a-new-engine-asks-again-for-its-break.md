# server/src/maintenance/aNewEngineAsksAgainForItsBreak.law.test.ts

An engine that boots inside a break asks again, for up to 20 seconds, when the
database's maintenance writer lane is busy, instead of exiting (2026-12-24: one
refused claim at 07:01:39Z rolled back the 01:00 Central cutover). Every attempt
offers the same token, another owner or a deliberate refusal is never retried,
and a lane that never opens still refuses the boot.
