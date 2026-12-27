# tests/a-check-at-commit-has-its-own-rights.law.test.ts

A deferred trigger runs at COMMIT as the login that saved, not inside the function that did the work. Every one a migration creates runs a SECURITY DEFINER function, so the engine login that may read no table can still save.
