# tests/cash-tables-follow-human-play.law.test.ts

Dan 2026-12-03: cash tables follow human play, not a fixed curve. fn_cash_hourly_table_range runs the weekday schedule measured from 30 days of human cash play (169 table-hours, never fewer than two tables above the most human tables seen in that hour), Saturday and Sunday stay at least a third higher, the quarter-hour step-down stays, and tournaments are never counted. Native proof: scripts/ci/test-cash-tables-follow-human-play-postgres.py.
