# tests/sunday-runs-a-quarter-more-cash-tables.law.test.ts

Owner order 2026-12-13: "sunday should always have 25% more cash tables at all hours then any other day." On Sunday in Chicago the horse-only cash table cap is ceil(weekday cap x 1.25) in every hour, computed from the weekday number, so it is always above the same weekday hour (5 for 4, 3 for 2, 8 for 6). This replaces the 2026-12-03 20% weekend ceiling for Sunday only; Saturday keeps it. The minimum the engine alarms read stays the weekday minimum. No later migration may drop the Sunday rule from fn_cash_hourly_table_range.
