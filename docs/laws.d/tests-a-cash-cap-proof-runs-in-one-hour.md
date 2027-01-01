# tests/a-cash-cap-proof-runs-in-one-hour.law.test.ts

A native proof that reads the present hourly cash cap pins one Chicago hour first (`scripts/ci/cash_cap_fixed_hour.py`) or installs its own fixed range, so a run that crosses an hour never compares two caps.
