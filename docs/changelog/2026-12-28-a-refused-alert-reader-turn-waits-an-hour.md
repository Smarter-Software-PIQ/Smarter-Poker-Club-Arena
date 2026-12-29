# A refused alert reader turn waits an hour before the next try

2026-12-28. Carried from #11516. Operations Mac only, no app change.

The alert reader hands each batch to its chat. When the account's usage limit is reached, the chat ends the turn in about two
seconds. The plugin read that as a finished turn, so every new alert queued the batch again and used up another refused turn
(seen 2026-11-20). An ending caused by the usage limit now counts only an hour after it happened: at most one try an hour.

This does not restart the reader. It last read an alert on 2026-12-03, for the separate reason recorded on #13048: its chat was
interrupted and no longer starts a turn when woken.
