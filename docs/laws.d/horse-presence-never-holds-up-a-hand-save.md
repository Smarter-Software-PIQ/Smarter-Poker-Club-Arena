# tests/horse-presence-never-holds-up-a-hand-save.law.test.ts

The horse presence tick locks `profiles` rows with `FOR NO KEY UPDATE`, never `FOR UPDATE`, so the foreign key check in a tournament hand save never waits for the minute watch transaction the tick runs in. A row another writer holds is still skipped.
