# Every Horse decision keeps its record

December 13, 2026. Record only: no Horse decision changes.

## What was missing

The December 13 audits could prove only 42% of the week's Horse tournament preflop decisions hand by hand (23,388 of
56,013). Two things were missing. Nothing said which rule made a decision unless an option changed it, and no
per-decision EV was kept anywhere an auditor could read it; the cash audit had to replay the engine to name rules, and
the option guard has per-hand receipts only for options.

The audits also believed a Horse's folded cards were not stored. They are: since November 20 every Horse's own dealt
cards are kept in the private table of every Horse's own dealt cards (migration 20261120014240). Measured on December 13: one
hour of hands had 14,354 Horse seats and 14,354 card rows. This change does not repeat them.

## What changed

Each accepted Horse decision, in cash, tournament and Lightning hands of every game, now keeps a compact record:

- where it is: the accepted action's position in `hand_history.actions` and the Horse's seat (the street, amount and
  action are already there);
- the executed action, and the action the decision asked for when the table executed another (a fallback is marked);
- which rule made it: the deciding route and the trail it came through (the preflop route, the tournament decision
  sources, each receipted rule that changed the action, each outer policy step that changed it, a guard, a policy
  owner that computed it, the math core, a fallback);
- whether an option changed it (the option receipts it carried);
- the price: where the engine computed EVs for the decision, the EV of the chosen action and of the best priced
  alternative (the engine's EV sites, the Omaha math core, the tournament utility, the priced Omaha receipts).

After the hand's own commit, the records go to a new table, `ca_horse_decision_records` (migration 20261214035854),
one row per hand, through their own detached writer (`server/src/services/HorseDecisionRecords.ts`). The writer is
never awaited, never throws, gives up after 5 seconds, sheds past 32 open writes or 300 hands a minute (100 from December 14 to 17), and rests after
a failure. A failed write loses only that record.

To read a decision with its cards: join `ca_horse_decision_records` (each element of `decisions`) to
the private Horse dealt-card table of migration 20261120014240 on `hand_id` and the seat, and to `hand_history.actions` at the ordinal.

## What it can hold

No card and no person. The record holds labels from a closed alphabet, ordinals, a seat, action words and EVs. A label
that reads as a card is dropped before it is stored, and the table refuses any string that starts with a card. A
decision is kept only when the hand's roster names its player a Horse. Players never see it: RLS is on with no
policy, browsers have no access, and the service role can insert and read but not update or delete.

## Volume and retention

Measured on December 13: 44,437 hands in 24 hours (839 with a person), and 129,345 Horse decisions in 14,309 hands
over six hours (9.0 a hand), about 400,000 decisions a day. On the flag-off check's 34,254 seeded decisions a
record averaged 128 bytes (largest 412), so a stored hand is about 1.3 KB with its row and index overhead: about
44,000 inserts and 58 MB a day today. Every hand is kept 30 days, the same for every hand whether or not a person
was dealt in (a Horse hand is treated like a real hand: retention is never tiered by who was seated), then removed by
a bounded `pg_cron` job every ten minutes. At today's volume the table holds about 1.7 GB. The writer's ceiling was 100
hands a minute until December 17, sized on the daily average; it shed 23 to 35% of the 8 PM and 9 PM hours, whose
busiest minute holds 229 hands. It is 300 since (1.3 times that minute): a runaway guard, 15.2 GB held if every minute
of 30 days ran at it. Storage is bounded by the one 30-day retention, never by shedding
(`2026-12-17-decision-records-are-kept-at-the-evening-peak.md`).

## What it does not change

No Horse decision. The engine's EV sites return exactly what they returned and draw the same randomness; the record is
built after the decision is final and noted after the action was accepted; nothing on the decision path reads it.
`server/src/engine/everyHorseDecisionKeepsItsRecord.law.test.ts` pins that. The flag-off check shows 0 differences
in 34,254 decisions against main, and the same 34,254 decisions replayed with every record built inside the live
decision scope also show 0 differences.
