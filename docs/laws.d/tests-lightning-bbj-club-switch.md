# tests/lightning-bbj-club-switch.law.test.ts

Locks end-to-end enforcement of `clubs.bbj_rake_enabled = false` for Lightning cash tables across `loadTable()`, `LightningHandHost.ts`, and `LightningJackpot.ts` so a club with BBJ rake disabled never drops BBJ fees or triggers BBJ payouts in Lightning.
