# tests/every-ledger-name-reader-uses-the-shared-rule.law.test.ts

Every script that reads supabase_migrations by name asks scripts/ci/recorded-as-this-file.mjs, so a row whose version is another committed file's is never read as this file's install (the release plan and the queue rehearsal were the last two readers without it), and the reserve script refuses a name another migration already has (2026-12-17, incident cef017f8).
