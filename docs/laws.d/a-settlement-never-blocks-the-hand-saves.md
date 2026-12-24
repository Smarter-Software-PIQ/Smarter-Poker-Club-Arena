# tests/a-settlement-never-blocks-the-hand-saves.law.test.ts

No migration may lock a club row `FOR UPDATE` while it installs: every hand save needs `KEY SHARE` on that row and waits. `FOR NO KEY UPDATE` does not block it.
