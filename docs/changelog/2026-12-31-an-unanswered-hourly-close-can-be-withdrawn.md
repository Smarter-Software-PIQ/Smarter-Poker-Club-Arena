# An hourly table close whose answer was lost can be settled (2026-12-31)

When the engine asks the database to close a cash table and the answer is lost, it cannot tell whether the players were
cashed out, so the table must wait. A new database function settles it: it returns the receipt if the close went through,
or withdraws the request so that it can never move anyone later. Nothing uses it until the engine half ships.
