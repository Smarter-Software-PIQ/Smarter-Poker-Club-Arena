---
group: Process Defects Found On The Way
options:
  [
    holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole,
    holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool,
  ]
kind: process
guards: [server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts]
---

### A field total was judged as one player's play (pooled42, 2026-12-25)

- Symptom: none in play. Two tables of add-ons, one of them read by the knockout option that is on, sat on the list of tables "never tested for pooling people and Horses". People do take add-ons less often than Horses (0.12 against 0.18 per purchase in free buys), so read by the letter of the clause the table is refuted and its option goes down to watch-only.
- Why and how: the clause knew two kinds of table, one that holds a player's play and one that keeps the two populations apart. The add-on tables are neither. A cell says what the whole field of an event will do, and its reader multiplies it by the entries of that event. A person in the field moves that total by his own weight, not by the difference between him and a Horse.
- Measured: the final add-on share with everybody and with people taken out, each event once, on the table's own events (the query gives all nine stored cells back). Free buys 0.17957 against 0.17979 (65 events, 327 of 98,655 purchases are people's), paid events 0.20039 against 0.20055 (334 events, 88 of 58,207). The worst cell moves by 0.16 of its own standard error, the largest single event by 0.0088. The due add-ons: worst cell 0.28 of its error, largest event 0.0409. On every event to 2026-12-25 the figures are 0.20 and 0.31.
- Fix: a kind of its own, `whose: field-total`. The record says what is counted, why no player is priced with it, the one function it is read through, and the measured effect of people per cell, which may not exceed the cell's own standard error.
- Guard: law F of `aFittedShadeDeclaresWhatItPools`. The kind is no way round the clause: it is held to the two tables by name; every cell is keyed by the event's class; the cells tested are the table's cells with the errors the table stores; no module imports the table past its one reader; and every use of that reader is multiplied by a count of the field. A law case dresses the refuted re-shove table as a field total, and then a rate keyed by event class whose reader leaves the count out, reads it twice, multiplies it by a stack, or hands it to another module: each fails.
- Gap (open): the query is run by hand; nothing re-reads the effect as the share of people in a field grows. At today's difference the worst cell moves by one standard error when people are about three times as many.
