# tests/lightning/the-lightning-pool-counter-never-shows-at-the-table.law.test.tsx

Pins the owner ruling of 2026-12-22 that the Lightning pool counter (players in the pool, session hand count, hands-per-hour pace) is internal only and never renders at a table: the in-pool HUD renders none of the three even when the data is present, does not read pool health or pace at all, and neither TablePage nor MultiTablePage reads Lightning pool health.
