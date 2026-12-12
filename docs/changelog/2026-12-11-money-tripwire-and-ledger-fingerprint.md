# 2026-12-11: a money drain trips the wire while it happens, and the ledger's fingerprint lives off-site

Security programme, money tripwire lane.

## What was missing

- Every money check here is a reconciliation. A drain through a working money
  function is journaled honestly and balances in all of them; nothing said
  "chips are leaving faster than ever, right now".
- Every record that vouches for `chip_ledger` history lives in the same
  database. A master who rewrites history rewrites the vouchers too.

## What changed

- `20261211213707_a_money_drain_trips_the_wire_while_it_happens.sql`:
  `public.fn_ca_money_tripwire`, pg_cron `ca-money-tripwire-5m`. Four signals
  (account credit, fan-in, platform outflow, replay) against thresholds derived
  from production's own 30 days, one row each in
  `smarter_private.ca_money_tripwire_settings`. A hit writes an incident row and
  one Production Alerts warning (money_integrity, never the owner's phone). The
  platform outflow freeze tier also opens the emergency money freeze of PR
  #13188, once per 24 hours, switchable by one row. The migration refuses to
  install without that freeze. docs/security/MONEY-TRIPWIRE.md.
- `scripts/ci/ledger-fingerprint.mjs` and `.github/workflows/ledger-fingerprint.yml`:
  each settled Chicago day of `chip_ledger` hashed in the runner, chained, and
  appended to the `ledger-fingerprints` branch; each run verifies the chain and
  recomputes past days; a mismatch fails, opens an issue and records
  `LedgerFingerprintMismatch`. Rides the hourly Schema Integrity Audit; no new
  timer, no new credential. docs/security/LEDGER-FINGERPRINT.md.

## Measured

Production, read-only aggregates through the Supabase MCP, 30 days to
2026-12-11: see the threshold table in docs/security/MONEY-TRIPWIRE.md. Native
fixture of 1.12 million legs: one tripwire run over a full 24 hours costs
140 to 200 ms.

## Close-out

- Owning source: the detector is new (no prior writer to fix); the freeze is
  the existing #13188 door; the fingerprint reuses the manifest's canonical row
  form and the v1 row checksum.
- Fails before / passes after: 26 of 27 tripwire cases fail before the
  migration, 27 of 27 pass after; 17 of 17 fingerprint cases pass and the script
  did not exist before.
- Hardening: `tests/a-money-drain-trips-the-wire-while-it-happens.law.test.ts`,
  `scripts/ci/ledger-fingerprint.test.mjs`, and two new rows in
  `tests/every-emitted-alert-has-a-reliability-class.law.test.ts`.
- Not done here: a repository ruleset forbidding force-push and deletion on
  `ledger-fingerprints` (a settings change); the cron roster count in
  `docs/attestation/cron-roster.tsv` moves when the job is read live after
  install, as that file's law requires.
