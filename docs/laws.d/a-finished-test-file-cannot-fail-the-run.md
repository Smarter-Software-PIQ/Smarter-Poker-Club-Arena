# tests/a-finished-test-file-cannot-fail-the-run.law.test.ts

Background work that outlives a client test file can still read its closed page and prints nowhere, so it cannot fail a run whose tests all passed; an error thrown then still fails it.
