# A Stripe delivery that never answered is paged

The World Hub webhook keeps a failed Stripe event since 2026-12-25, and `fn_sp_critical_scan` pages a row on `failed`. A handler killed before it could record anything leaves its row on `processing`, and a row that failed once and was never sent again stays on `retrying`. The scan read neither.

It now pages a claim older than an hour and a failure or break deferral older than a day. The existing step closes the page when the event is done. On production no row matched on December 26.

`20261226075418` edits the installed body in place, pinned before and after by md5. Law: `tests/a-critical-page-closes-when-its-condition-ends.law.test.ts`.
