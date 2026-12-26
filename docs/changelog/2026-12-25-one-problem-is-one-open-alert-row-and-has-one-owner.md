# One problem is one open alert row, and has one owner (2026-12-25)

**What was wrong.** `HostEnvCredentialRejected` stood at 15 firing rows for one refused key and
`ProviderAccountWatchCoverageGap` at 12 for one refused token. Separately, on 2026-12-24 several sessions
built the same fix for one stuck migration, and two merges left laws that contradicted each other.

**Why.** Each daily check put the day in its event key, so the store saw a new event every morning. The
store also kept the first severity of a firing row and dropped every later payload. A single accepted key
closed the warnings of every other key, because one resolved `host-heartbeat` row closed all rows of its
alert name. Claims existed only for Reliability Controller incident ids, and a stuck migration has none.

**What changed.**

- A producer names the problem in `payload.problem_key`. While it lasts, one row is updated
  (`last_received_at`, `delivery_count`, the highest severity, each different payload in
  `evidence_history`). Recovery closes that row only. The next failure opens a new row (`20261225162754`).
- The rows already open are linked to the oldest row of their problem (`merged_events`, `merged_into`).
- `smarter_private.fn_claim_incident_key` claims a short name for eight hours and names the holder
  (`20261225162917`). A pull request says `Incident: <key>`; the later of two open ones fails the
  Ownership map check. The steps are in `AGENTS.md`.

**What stops it coming back.** `operational_alert_conditions` has one row per problem, by primary key.
`scripts/ci/test-one-open-alert-row.py` shows both faults on the production functions and then the fix,
including ten deliveries and eight claims at once. `tests/one-problem-is-one-open-alert-row.law.test.ts`
refuses a day in a firing key of a Mac producer. World Hub has the same law for its producers.
