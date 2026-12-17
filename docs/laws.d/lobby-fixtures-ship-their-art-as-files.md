# tests/lobby-fixtures-ship-their-art-as-files.law.test.ts

The compact lobby rows and game lobby card fixtures build once per worker through tests/e2e/support/fixtureBundle.ts, emit tournament pictures as files served by a Playwright route instead of data URLs, and keep each page script under a fixed budget. Before 2026-12-17 they pushed 12.8 to 13.9 MB scripts per test, and WebKit timed out parsing them on busy runners.
