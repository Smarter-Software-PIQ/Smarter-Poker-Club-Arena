# tests/the-open-horse-collusion-rows-close-in-small-steps.law.test.ts

The clean-up of old `collusion_tracking` rows that name a Horse runs in small capped steps outside the hourly break, never changes a row between two people, and unschedules its own job on the first run that finds nothing left (Dan, 2026-12-22: "there can never be collusion if its against a horse").
