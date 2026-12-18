# Every ledger name reader uses the shared rule (2026-12-18)

Incident cef017f8: two different migrations shared one 60-character name, the first
installed, and every reader of `supabase_migrations.schema_migrations` that matched
by name read the second (20261217162721) as installed. #13635 moved the applier,
queue check, installer plans, window installer, door checks and live gate onto
`scripts/ci/recorded-as-this-file.mjs`; #13634 renamed the file and taught
`new-migration.mjs` to avoid taken names. It installed at 04:24 UTC on Dec 18.

Three readers were still outside that rule:
- `scripts/ops/release-plan.mjs` (the evening release plan's window queue);
- `scripts/ci/window-queue-rehearsal.mjs` (which files the PR rehearsal treats as pending);
- `scripts/reserve-migration-version.sh`, the second generator, which still accepted a
  taken name (the database refuses a second ledger row with a taken name, so such a
  file can never install).

All three now use the shared rule or refuse the name, and
`tests/every-ledger-name-reader-uses-the-shared-rule.law.test.ts` refuses any script
that reads the ledger by name without it.
