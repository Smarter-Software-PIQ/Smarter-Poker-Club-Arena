# Home Game Reports Reach The Report A Bug Chat

Before: Report A Problem, an underage flag, a listing or host report and a
Home Games help request reached only the staff page. Every other report on the
site arrives in the owner's Messenger Report A Bug chat with a phone push.

After: `smarter_private.hg_report_to_inbox` writes the same `[BUG]` ticket in
the report's own transaction, and the ticket table's existing
`zz_bug_report_reaches_owner` trigger delivers it. The message names the group,
the game and the player and never an address. Owner ruling: Dan, 2026-12-18.

Regression guard: World Hub `home-game-report-inbox-postgres.test.mjs` fires
all four tables on PostgreSQL 17 through the real delivery function.
