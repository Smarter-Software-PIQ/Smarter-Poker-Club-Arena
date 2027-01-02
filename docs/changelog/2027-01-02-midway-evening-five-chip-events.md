# 6:30 PM is a 5 chip bounty and 7:15 PM a 5 chip deep stack (2027-01-02)

Owner, 2027-01-02 11:14 to 11:15 Chicago: "remove the 20 chip bounty at 6:30 for today, and all future
dates, refund the players", "or replace that with a 5 chip bounty", "change the 7:15 5 chip bounty, to a 5
chip deep stack with a 500 chip guarantee. (for all days)".

| Start   | Before                | Now                                                   |
| ------- | --------------------- | ----------------------------------------------------- |
| 6:30 PM | 20 Chip Bounty, 1,000 | 5 Chip Bounty, 250, the 11:30 AM event's terms        |
| 7:15 PM | 5 Chip Bounty, 250    | 5 Chip Deep Stack, 500, 10,000 stack, 8 minute levels |

The 8:00 PM Prime Time 20 Chip Bounty is another series and stays.

1. `20270102171755` changes the calendar and gives the new terms to the posted events of January 3 and 4,
   which nobody had entered.
2. `20270102171935` cancels tonight's 20 Chip Bounty and returns every entry, 20 chips each.
3. `20270102171938` cancels tonight's 7:15 PM 5 Chip Bounty and returns every entry, 5 chips each.

The cancellation authority admits one event per transaction, so the refunds are two files. The engine posts
tonight's new events from the calendar.

No satellite fed the 6:30 PM event on any date and no ticket was good for it, so no satellite seat was owed.

## Proof

- Rolled-back blocks on production, 2027-01-02: the 20 chip event returned 80 to 4 entrants, the 7:15 PM
  event 30 to 6, wallets up by exactly that. A converted 6:30 PM row equals a posted 11:30 AM row in every
  column but identity and time; a converted 7:15 PM row differs from the 10 Chip Deep Stack in name and price only.
- `tests/unit/midwayEveningFiveChipEvents.pg.test.ts` runs the files in PostgreSQL.
- `everyMidwaySeriesCanBePosted.law.test.ts` builds the new series with the engine's own builder.
