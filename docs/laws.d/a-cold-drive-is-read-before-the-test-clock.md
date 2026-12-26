# tests/a-cold-drive-is-read-before-the-test-clock.law.test.ts

A local Vitest run whose selected tests read `supabase/migrations` reads the whole directory once, sixteen files at a time, before the first test starts, so a cold shared drive never spends a test's 30 second limit; the limit is unchanged and hosted CI is untouched (2026-12-25).
