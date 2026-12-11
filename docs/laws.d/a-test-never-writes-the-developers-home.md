# tests/a-test-never-writes-the-developers-home.law.test.ts

Every test file runs with a throwaway HOME, set in `tests/setup.ts`, so a workflow step's own bash run under a law test writes `~/.ssh/known_hosts` and `~/.ssh/standby` into a temp directory and never into the developer's account (after every pre-push on the owner's Mac replaced the real `~/.ssh/known_hosts` with a fixture line on 2026-12-08 and three times on 2026-12-10, dropping the engine and Backup host pins).
