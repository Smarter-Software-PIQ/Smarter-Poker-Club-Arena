# A money freeze reaches the owner by name

## What was wrong

Read back from the freeze of 2026-12-23 (11:46 AM to 12:29 PM Chicago):

- Nobody was told it was a freeze. `fn_ca_owner_page_kind` answers NULL for every row a freeze writes, so the owner's bell said "Tables Have Stopped Dealing" at 11:47 AM and linked to a tournament.
- The account that gets those pages cannot end a freeze, and the screen did not say which account can.
- After the clear the alarm could not freeze again for 24 hours. Its incident also stayed open until 12:46 PM, so new outflow would have raised nothing.
- The evidence followed the sliding hour and emptied while the freeze lasted.
- The screen said every chip was frozen. 106 hands finished during that freeze.
- A drain below 1,000,000 chips an hour raised nothing, however long it ran.

## Why

The alarm was written for one trip. Its cooldown stopped a false alarm from repeating by going blind, because nothing recorded which chips a person had already judged. Its evidence lived on the incident, which every run overwrites. The owner's page was left to a list of alert names that no freeze was ever added to.

## What changed

- The freeze row tells the owner account, every senior platform recipient and the owner's Messenger, once when it opens and once when it ends. A failed, slow or cancelled delivery never costs the freeze, and the next run repeats it.
- Once a person clears a freeze, outflow is counted from the moment the alarm tripped. The chips they were shown cannot freeze twice. Chips that left later can, those that left while the freeze was open included. The cooldown setting is gone.
- An alarm that trips inside a freeze opened by hand is told by itself and shown on the screen.
- Unfreeze names the freeze that was read. If another one has opened since, it stays.
- The trip keeps what the alarm saw, with one account counted once however many routes paid it, and the Money Freeze screen shows that.
- The screen says what is stopped, what continues, and that the owner account is the one that can end a freeze. Who can end one is unchanged.
- 1,500,000 chips out in 24 hours raises one fleet alert for the agents and never freezes or messages the owner. The largest 24 hours in 35 days, without Horse top-ups, was 474,417.

## What stops it coming back

`cases-around-a-freeze.sql` runs on PostgreSQL 17 before and after the migration in the shared proof job. `tests/a-money-freeze-reaches-the-owner.law.test.ts` reads the newest version of each function, so a later replacement is held to the same rules.
