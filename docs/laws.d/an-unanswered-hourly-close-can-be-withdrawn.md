# tests/an-unanswered-hourly-close-can-be-withdrawn.law.test.ts

An hourly table close whose answer was lost is settled by `fn_cash_hourly_table_withdraw`. It waits on the lock the close takes first, returns the close's receipt if there is one, and otherwise writes a receipt that withdraws the id, so a request that arrives late moves nobody. A paid close can never be withdrawn, because the close pays and writes its receipt in one transaction under that lock. The law also pins that order in the newest `fn_cash_hourly_table_close`. Proof: `scripts/ci/test-an-hourly-close-can-be-withdrawn.py`.
