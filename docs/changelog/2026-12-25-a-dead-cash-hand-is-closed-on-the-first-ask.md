# A Dead Cash Hand Is Closed On The First Ask

When a dealt chair no longer holds the stay it was dealt to, the database refuses the whole cash hand. The table then deals nothing until that hand is closed, and the resume door closed it only once it was two minutes old. On December 25 UTC table 3517278a waited eleven minutes, two of them because of this rule.

## Why the two minutes were there

The refusal was looked up by table and time: any "exact seat generation missing" failure on the table from one minute before the hand was saved to five minutes after. Without the wait, a second hand saved within a minute of the first one's refusal could have been closed on a refusal that was not its own. The test shows the old function doing exactly that.

## What changed

`smarter_private.hand_submission_dispose_refused_vacated` now reads the refusal by the hand's own key, the one the settlement writes. The three refused hands of December each match one row. With the exact refusal in hand there is nothing left to wait for:

- the refusal is committed and moved no chips
- a stay that ended never returns, so the hand can never be accepted
- the table's lease is no longer the dealer's
- the caller holds the lock every settlement of that hand must take first

The other branch (thirty minutes, every chair closed), the freeze, the tournament exclusion and every zero-effect proof are unchanged.

## Works with either engine

The engine already asks this door a few seconds after a refusal, so the table is free on that first ask. The engine's own two-minute recheck stays as the fallback.
