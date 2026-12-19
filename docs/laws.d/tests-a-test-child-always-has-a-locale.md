# tests/a-test-child-always-has-a-locale.law.test.ts

Every child a test starts inherits a named locale: tests/setup.ts sets LANG (en_US.UTF-8 on macOS, C.UTF-8 elsewhere) when neither LC_ALL nor LANG is set, because PostgreSQL 17 on macOS refuses to start without one ("postmaster became multithreaded during startup"); the law starts a real PG17 from a locale-less environment, and also pins the vitest globalSetup that warns once when a Mac run has no owned SSD TMPDIR.
