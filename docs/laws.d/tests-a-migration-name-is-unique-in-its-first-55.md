# tests/a-migration-name-is-unique-in-its-first-55.law.test.ts

No two migrations since 2026-11-10 share the first 55 characters of their names, because the applier answers ALREADY-APPLIED by that prefix and would never run the second. Found 2026-12-17, when a Horse option register file was skipped and every engine build carrying it was refused.
