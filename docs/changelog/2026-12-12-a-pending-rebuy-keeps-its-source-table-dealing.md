# A pending rebuy keeps its table dealing

A tournament can lose a live seat while the player still has a decision to make.
The table may keep dealing. The engine now waits for the registration to settle
before it chooses that table for closure, and counts held seats at every
receiving table. Other eligible tables can still merge.

If an arrival takes the last available seat while a hand finishes, the
engine can ask the database to cancel the unstarted closure immediately.
It leaves the dealer in place until the database confirms the cancellation.

The change preserves rebuy deadlines,
showdown timing, the 250 ms engine budget, existing move receipts and the
recovery rules for a table already committed to a break.
