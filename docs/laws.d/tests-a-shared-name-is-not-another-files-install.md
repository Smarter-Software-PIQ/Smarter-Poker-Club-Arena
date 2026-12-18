# tests/a-shared-name-is-not-another-files-install.law.test.ts

A schema_migrations row records a migration file when it carries that file's version, or when its name matches and its version is not the version of another committed file. Every installer path reads it that way, so a file that only shares a name with an installed one is still installed, and a new migration may not take an existing name. Found 2026-12-17, when 20261217162721 was skipped behind 20261214041555's row and the 7 PM engine cutover shipped nothing.
