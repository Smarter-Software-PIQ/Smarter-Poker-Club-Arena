# tests/a-migration-install-waits-out-the-hourly-break.law.test.ts

A merged migration whose install run starts inside :50-:03 UTC holds its place until :04 instead of being refused.
