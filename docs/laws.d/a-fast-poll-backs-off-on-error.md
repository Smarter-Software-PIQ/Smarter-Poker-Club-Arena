# tests/a-fast-poll-backs-off-on-error.law.test.ts

A read that asks faster than every two seconds (Crash clock read, queued cash-out watcher, Mystery chest offer) keeps its own pace while it is answered and waits longer after each consecutive error (`src/lib/errorBackoff.ts`); the first answer resets it.
