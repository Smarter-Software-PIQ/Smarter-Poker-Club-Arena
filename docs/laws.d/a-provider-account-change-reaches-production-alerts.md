# tests/a-provider-account-change-reaches-production-alerts.law.test.ts

A new, changed or removed provider account item (GitHub rulesets, Vercel
tokens, members, roles and integrations, database login roles) and every new
sensitive provider audit event raises one Production Alert; the first run of
each kind only records the baseline, and a kind that could not be listed
completely is never diffed. Migration 20261212000543, native proof
tests/sql/provider-account-watch-2026-12-11/run.sh, reader World Hub
pages/api/internal/provider-account-watch.js.
