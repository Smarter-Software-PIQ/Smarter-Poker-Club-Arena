# tests/a-docs-change-runs-the-tests-that-read-it.law.test.ts

A docs-only pull request runs, in the ungated compile job, every test that reads a docs/ path it changed whenever that test's suite is skipped, so a doc edit cannot turn main red unseen (#11791, 2026-11-22).

The engine tests it picks run in two passes: the timing laws first, one at a time, then the rest without them. Until 2026-12-31 they ran side by side, and one failed because the machine was busy (alert 466703).
