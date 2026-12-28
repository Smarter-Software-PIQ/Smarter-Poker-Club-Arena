# A break records its own end (2026-12-28)

"Busted players waiting to be recorded" paged critical after most three-hourly engine cycles. Nobody was
stuck. When a break ends the break row is deleted, and its log row is written about a tenth of a second
later. A watch that ran in between saw neither and counted the five frozen minutes as play.

Deleting the row now leaves the break's start and end behind in the same transaction, and the function
six watches use to leave breaks out reads it. On PostgreSQL, in the gap: 7.0 minutes before, 2.0 after.

Pinned by `tests/a-break-records-its-own-end-as-it-ends.law.test.ts`.
