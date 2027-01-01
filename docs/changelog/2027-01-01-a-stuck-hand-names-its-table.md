# A stuck hand names its table

"Tables Are Stuck After A Hand" goes out about a hundred seconds after a hand
stops being saved. It could only name tables the watch counts as stopped, and the
watch excuses a silent table for four minutes while the rest of its event deals.
With one table stuck the owner read "The alert does not say which tables", and
because the message was about no game, a second one about the same event followed.

Migration `20270101200926` names the silent tables that are excused only for that
reason when none is counted as stopped, one table by its own name, and ties the
message to its event. It has an effect once the engine lists such a table (#15787,
`2027-01-01-one-hand-that-cannot-be-saved-waits-at-its-own-table.md`).

**Pinned by** `tests/unit/anOwnerAlertIsLimitedPerGame.pg.test.ts`.
