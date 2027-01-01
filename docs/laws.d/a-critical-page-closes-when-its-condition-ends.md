# tests/a-critical-page-closes-when-its-condition-ends.law.test.ts

2026-12-24: `fn_sp_critical_scan` raised ten kinds of critical page and closed two, so two "Midway Free Buy is not on the board" pages of 2026-11-07 and a chip supply page of 2026-10-16 were still firing. Migration `20261224222558_a_critical_page_closes_when_its_condition_ends.sql` asks each open condition again where it lives and closes the page when it has ended; one that still holds or cannot be read stays firing. This law requires every kind of page the scan raises to be closed by it or named as one a person closes, and every later rewrite to keep the step.

2026-12-26: a Stripe webhook row left on `processing` for an hour, or on `retrying` or `deferred` for a day, is paged like a failed one, and a later rewrite of the scan keeps that.
