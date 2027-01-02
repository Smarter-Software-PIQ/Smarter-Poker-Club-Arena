# Club Health In One Place

2027-01-02. The health card that existed (`src/services/clubHealth.ts`) is drawn on the Admin Dashboard only. An owner put the same picture together from the Cashier, Player Management, Club Financials, Table Management and the tournament list.

Club Operations now shows Club Health to the owner and co-owners, under what is waiting for them:

- **Where the chips are:** the club bank, player wallets, cash tables, and what lent Horses hold. Each chip is counted once.
- **Last seven days:** gross rake and tournament fees against the seven days before, events that did not fill, members seen.
- **Whether the chips balance:** the Cashier's own check of the bank and every player wallet against the chip record. Yes, no and by how much, or could not tell. It claims nothing about anything that check does not read.
- **Horse Record:** chips lent, returned, result and rake, in total and by accounting week, once a club has borrowed a Horse.

**No figure is worked out twice.** Rake is Club Financials' own read over the same week that page opens on. Wallets are counted as Club Operations counts them. The one new read, `fn_club_health` (migration 20270102070559), answers only the chips, the events and the members, because nothing else did: the roster counts a Horse the bank has lent, who is a member for one visit, so Members Seen leaves him out by the lending record.

**Did not fill** is an event cancelled at or after its start with fewer players than it needs and never dealt. One called off before its start is not counted. On January 2 that was 29 of 39 for one real club in a week, which no screen had said.

**A reading that could not be read says so.** It is never drawn as 0. With a database that does not have the new read yet, nothing is drawn.
