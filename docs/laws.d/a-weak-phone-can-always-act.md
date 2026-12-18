# tests/a-weak-phone-can-always-act.law.test.ts

On a weak phone the table stays responsive and a tap is always sent: no new `:has()` hangs on `.table-page` (it restyles the whole page on every change), the masthead line and the dealer button measure only when an input changes, and an engine request with a valid stored sign-in goes out without waiting on a lazy module (maverick22, hand 62825620, 2026-12-18).
