# tests/a-required-check-never-waits-on-a-silent-download.law.test.ts

Every workflow that decides a merge drops a code download GitHub has gone silent on and asks again, so one stalled connection cannot leave a finished pull request blocked (2026-12-26, #14568).
