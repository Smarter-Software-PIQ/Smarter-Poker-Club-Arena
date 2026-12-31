# Every payout is checked against what was owed

Totals can be right while the wrong person is paid. A load test of Lightning
hands, spins, jackpots and the Monday rakeback found no fault in the payouts,
but of the 26 errors it now plants, the scheduled checks reported only seven:
a jackpot share in the wrong wallet, a Lightning pot in the
wrong seat or a commission a cent short raised nothing.

Migration `20261231052454` adds three reads to the hourly conservation sweep.
Each works out what every player was owed and compares it with what was paid:

- `fn_ca_jackpot_payout_check`: jackpot shares and the wallet credits behind them.
- `fn_ca_lightning_stack_check`: a Lightning stack against its buy-in and hands.
- `fn_ca_weekly_payout_check`: club, agent and player payments against the
  week's certified plan.

`scripts/ci/test-payouts-under-load-on-production-schema.py` repeats the load
and the planted errors on a schema-only copy of production.
