# The Away Law Waits For Its Report (2026-12-22)

Two client publishes in a row (runs 51248739717 and 51249547558) stopped on `tests/a-table-brought-back-from-away-is-not-an-error.law.test.ts`. The product was right. #14006 made that report load `longFrameWatch` before it is sent, and the test still waited five empty ticks for it, so a busy runner that loaded the file late saw no report. With the file made 300 ms slow the old test fails every time and the new one passes. The test now loads both files first and waits for the report itself.
