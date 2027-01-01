# server/src/lightning/ALightningTableIsNeverEvictedAsIdle.law.test.ts

The idle sweep never gives up a table that serves Lightning: one whose own play is halted for Lightning, or one that still has a Lightning hand to settle, however empty its seats look. On 2026-12-30 it gave up a table with five hands on it (alerts 465918 and 465919); three were voided and two finished hands were never paid. A hand voided because its table was lost now raises `LightningHandHost.table_lost_mid_hand`.
