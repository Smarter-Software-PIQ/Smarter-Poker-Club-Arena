# tests/a-migration-name-is-unique-in-production-history.law.test.ts

From 20261217162721 on, no committed migration may share its name, or its first 55 characters, with another committed migration. The database's applier claim trigger refuses any install whose name is already recorded under any version, so a shared name can never install however the CI scripts read the history. Found 2026-12-17 22:12 Chicago, when 20261217162721 was refused with migration_already_applied behind 20261214041555's row and older-first held every newer file behind it; that file was renamed.
