# tests/a-deadline-counts-the-time-the-page-was-running.law.test.ts

A request deadline counts the time the page was running: a phone that froze past it still takes the answer that arrived meanwhile, a server that never answers is still given up on, a hidden tab is charged in full, and no client code calls `AbortSignal.timeout`, which older web views do not have.
