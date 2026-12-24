---
group: Process Defects Found On The Way
options: []
kind: process
guards: [server/src/services/supabase/theAllInEvIsAShareOfTheHandsOwnPots.law.test.ts]
---

### The all-in EV was multiplied by a total that was not the pot (evfix25, 2026-12-22; checked again by engine27, 2026-12-23)

- Symptom: `ca_hand_facts.ev_returned`, `ev_net` and `ev_net_bb` were wrong on all-in rows whose pot held dead money (a big blind ante, a dead blind post). 9,580 of 45,701 rows of hands with a person, Oct 1 to Dec 22. Still live: 761 of 3,411 rows in 548 hands from Dec 22 6:00 PM to Dec 23 9:45 PM Central, the largest 1.9 big blinds.
- Why: the equity is a share of the engine's own pots, and the facts writer multiplied it by a total it rebuilt from each seat's chips (`maxWinnable`), where a dead ante counts as a stake others must match.
- How it got there: #8463 (Oct 28) made the equity a share of each seat's pots, and its comment said the old total was the same number. It is the same only without dead money.
- Which check missed it: the only test of the stored return used a hand with no dead money, and every equity check passed because the equity was right. Nothing compared the stored total with the hand's own pots.
- Fix: the expected return is the equity times the settled pots the seat is eligible for. An all-in without pots that account for the chips stores no expected return and reports it. Results rows only: no chip, pot, payout, rake or Horse decision reads it.
- Guard: the law checks fifteen recorded hands against the engine's pots and an independent count of every runout, checks that the expected returns add up to the pot less fees, and refuses a total of the facts writer's own.
- Gap (open): stored rows keep the old number until a separate decision; a reader of `ev_net_bb` across the release must know it.
