# tests/a-table-brought-back-from-away-is-not-an-error.law.test.ts

A table brought back to the present after the page was away (hidden, app switch, lock screen) is caught up in the same task as the return and is never reported as an error; only a page that stayed in front and still fell behind is reported (2026-12-10).
