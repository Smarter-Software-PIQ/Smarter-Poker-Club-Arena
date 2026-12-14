# tests/digest-explicit-synthetic-drills.law.test.ts

## An explicit drill is not a production outage or a verified repair

The December 9, 2026 operations cohort included two `EngineCrashAlarmDrill`
firings (original inbox IDs 455204 and 455208). Both carried a JSON boolean
`drill: true` and a substantive `test` investigation. The generic metrics query
excluded `informational` only, so both counted toward production critical
failures. The original-event proof ignored `test` and used a recovery twin,
leaving a reviewed exercise looking like an unrepaired production failure.

## Source correction

Migration `20261210154729_digest_excludes_explicit_synthetic_drills.sql` changes
`fn_sp_daily_metrics_compute`, `fn_sp_digest_attention` and
`fn_sp_original_alert_proof` together. An explicit `test` investigation status or
JSON boolean `drill: true` identifies a synthetic observation. Alert names, a
string containing `true`, false flags and missing evidence do not exclude an
otherwise real alert.

All four generic production counts, the verified-fix count, the outside-break
restart count and the seven-day comparison baseline use that boundary. The
first real occurrence cannot be hidden by an earlier exercise. Stored daily
counts and original inbox records remain unchanged. New metric cohorts link
only their original production failures. An old count retains the original
failure or delivery cohort, including its synthetic events and recovery twins.

The original proof returns `kind: synthetic_drill`, `verified: false` and
`recovered: false`. It reports `reviewed: true` only when a `test` record has a
substantive root cause and evidence, a reviewer identity, and valid review and
investigation timestamps at or after the latest firing and no later than now.
The review reference explains the synthetic classification. A missing, stale,
malformed or future review stays unreviewed. Existing real outage recoveries
remain recoveries and do not become verified repairs.

The canonical digest already copies each proof's `kind`, `reviewed`,
`verified` and `reference`. Consumers can explain a reviewed drill from those
fields without interpreting a recovered event as a repaired incident.

## Regression proof and close-out

`scripts/ci/test-digest-synthetic-drills.mjs` starts an isolated PostgreSQL17
cluster, loads exact captured production definitions, executes the verbatim
migration, runs the actual metric subqueries and full attention/proof functions,
and removes only its own fixture. The existing required PostgreSQL accounting
shard invokes it from `scripts/ci/test-digest-original-alerts.py`.

The retained before/after case has three real critical failures and two drills:
the predecessor counts five and ignores the substantive drill review; the
successor counts three and returns two reviewed drills with zero verified
repairs. Mixed real/synthetic names, explicit false/string/NULL payloads, prior
synthetic history, old failure/delivery cohorts, malformed/stale/future reviews,
real recovery, verified-fix and outside-break restart counts are exercised.
It also proves original rows and daily metrics are unchanged, owner/ACL/OID and
search path survive, concurrent source drift rolls back earlier edits in the
transaction, exact postimages match, and replay refuses.

This is a database-only source change. It uses the protected merge and merged
migration installer. Its source/test evidence does not certify installation;
production completion requires migration history, exact function readback and
original-event proof for 455204 and 455208. No second engine release is needed.
