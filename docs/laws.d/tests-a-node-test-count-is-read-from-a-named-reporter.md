# tests/a-node-test-count-is-read-from-a-named-reporter.law.test.ts

A test that spawns node --test and reads a TAP count ("# pass N") passes --test-reporter=tap, because Node 24 prints the spec reporter where Node 22 prints TAP and the count would only match in CI.
