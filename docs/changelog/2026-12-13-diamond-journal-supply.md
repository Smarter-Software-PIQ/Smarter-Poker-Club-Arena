# Diamond journal supply snapshots

Two Training completion calls timed out inside the journal writer on December 13. Each award required a new sum over roughly 836,000 register rows.

The first migration captures signed changes on the register in private, transactional rows keyed by database backend. Only movements actually written affect the total. Updates reverse the old contribution before adding the new one. No balance, issuance decision, historical receipt, replay rule, or reconciliation function changes.

The second migration seeds the opening balance using the register total less all visible deltas in one statement snapshot. A change committed before that snapshot appears on both sides of the subtraction. A later commit contributes only through the delta. Separate transactions keep the scan outside the trigger installation lock. Transactions with an older snapshot can still use the original calculation. Concurrent awards retain the prior observed supply semantics.

Verify the sum of the private parts against the full signed register sum in one statement. If the first phase alone installs, the journal still runs its original calculation. A future reversal must restore the original writer before retiring capture. Never replay rewards to validate the change.

## Native PostgreSQL 17 rehearsal

The isolated custody fixture loaded the exact production writer preimage (MD5 `0f64c74772d556971760abc3962e7a6a`). Both migrations were tested with rollback before the isolated installation. A separate scale rehearsal started at 850,000 diamonds. A backdated mint of seven between phases and 21 concurrent mints of one through 21 across baseline creation yielded 850,238 in both the full ledger and private sum. A debit and a zero entry rolled back together without changing supply. A five-diamond journal insert stamped 850,243 and rolled back. Its local execution time was 2.249 milliseconds. Production latency still needs verification.
