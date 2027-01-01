---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/an-ops-read-runs-inside-a-read-only-transaction.law.test.ts]
---

### The Guard's Read-Only Reads Were Not Read-Only (lead-26 and sweepC, 2026-12-25)

- Symptom: asked for `transaction_read_only` in the form the option guard's pull used, production answers `off`. No write was ever sent that way (every read of the pull is a SELECT), but nothing would have refused one.
- Why and how it got there: `psql -c "SET default_transaction_read_only = on; SELECT ..."` is one string, so one transaction, and it has begun read-write before the SET runs. The setting only governs transactions that begin after it. The text reads as a guarantee, three tests required that very text, and the form was copied into the lane's own jobs.
- Fix: `scripts/ops/horse-option-guard-replay.sh` opens each read with a string of its own, BEGIN READ ONLY, and ends it with ROLLBACK. The statement timeout is SET LOCAL inside it.
- Guard: `tests/an-ops-read-runs-inside-a-read-only-transaction.law.test.ts` refuses the old text in any script under `scripts/ops` and runs the pull's own read function against a stand-in psql. The three tests that asked for the old text now ask for the transaction.
- Gap (open): the law reads `scripts/ops`. Scripts elsewhere that set the default when the connection starts (PGOPTIONS) are a different form and were not examined.
