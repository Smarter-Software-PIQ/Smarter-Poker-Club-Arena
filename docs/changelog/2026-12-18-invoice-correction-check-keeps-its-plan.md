# The invoice correction check keeps its plan between calls (2026-12-18, `20261218141053`)

## What was still slow
After the two passes on `fn_messenger_accounting_threads` (`20261218001243`,
`20261218043137`) the largest accounting inbox, 4,616 conversations, still cost
14.0 s of database time each time World Hub mapped it in batches of 100, about
3 ms per conversation. Almost every conversation's newest message is an invoice
delivery, so the preview walk calls `fn_messenger_invoice_visible_to` once per
conversation, and that call cost 1.2 ms while reading only 39 buffers.

## Root cause
The time was query planning. `fn_accounting_correction_is_unverified` was
`LANGUAGE sql` with `SECURITY DEFINER` and `SET search_path`. Postgres never
inlines such a function, and a SQL function that is not inlined builds a new plan
for its query each time a new executor runs it. `fn_messenger_invoice_visible_to`
is PL/pgSQL, so each call runs its `EXISTS` query in a new executor and
re-planned the helper's three-table join for every invoice. Inside one
set-based query the helper costs 0.02 ms per row, because its plan lives for the
query, which is why measuring the helper on its own always looked cheap.

## Fix
The same body as PL/pgSQL, which keeps its plans for the session. Same
signature, volatility, definer, search_path, owner and grants. Proved on
production before the file: `fn_messenger_invoice_visible_to` over the 4,545
invoices behind that inbox, 5,588 ms with the live helper and 384 ms with a
PL/pgSQL copy, 0 differing answers. The migration's probe checks the new body
against the old SQL body on every correction invoice and the newest ordinary
invoices before it commits.

## Why it broke, and the guard
The helper was written as a one-line SQL function, which is the cheap shape for
a set-based query, and then called one row at a time from PL/pgSQL, where the
same shape is the expensive one. Nothing measured the call in that context.
`tests/a-per-call-visibility-helper-keeps-its-plan.law.test.ts` reads the
2026-12-03 schema snapshot and every later migration, and refuses any messenger
or accounting-correction helper that reads a table, is called from PL/pgSQL, and
is a SQL function Postgres cannot inline. Run against the snapshot without this
fix, it names exactly this helper.
