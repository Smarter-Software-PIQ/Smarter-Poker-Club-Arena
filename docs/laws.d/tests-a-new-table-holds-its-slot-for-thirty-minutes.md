# tests/a-new-table-holds-its-slot-for-thirty-minutes.law.test.ts

A Horse-only table keeps its hourly-cap slot for its first 30 minutes (`fn_cash_hourly_table_settle`): an empty table takes a slot by rank only from a worse settled table, and the floor drains the worst settled tables first, keeping the cap hard. Found 2026-12-01, when 30 of 129 closures in a day closed a popular game's feeder 4 to 8 minutes after it opened.
