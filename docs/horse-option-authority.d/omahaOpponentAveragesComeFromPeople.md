# omahaOpponentAveragesComeFromPeople: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). **Evidence NOT MET (not graded).** Its bars were written and hashed before the option code, the amendments before any hand of a window was read: lane record `pooled42/BARS-E.md` (sha256 `71b080435c5eba7fe30114b3a2cbc17ecaa481fbe8515339049e7c60a7d1a122`), `BARS-E-AMEND-1.md` (sha256 `c3d303c4b5005c5cb02d96f46e4c9eb36f5af978358f24d4327e44976f3cb90c`) and `BARS-E-AMEND-2.md` (sha256 `6da0549b6da27e6a0a1d22fe1b1d986911c64fe676da4dc5c15e91610f9b4e07`).

Built 2026-12-25 by PLO lead-26 worker pooled42. Owner, 2026-11-26: "the stats need to be used against human players, not horses". That order is why it exists; it goes on when it is shown to do no harm. Root cause and guards: `docs/horse-root-causes.d/a-stranger-was-guessed-to-play-like-a-horse.md`.

## What It Does

PLO4 and PLO5, cash and tournaments (a tournament reads its game's cash cells: people have played too few). PLO6 is unchanged. The eight averages a decision reads about a player it does not know (hands played, hands raised, first-in raises, 3-bets, fold to a 3-bet, bet when checked to, fold to a bet, river call) are people's, by table size, instead of the averages of 1,000 Horses. Every reader of the opponent envelope takes them: prices, shrunken rates, style and tight reads. Two sister options cover the other games; no decision is in two of them.

- THE EDGES STAY MEASURED ON HORSES (ruling of lead-26, 2026-12-25). The envelope's edges are the lines past which a read acts, not averages, and people's own spread is so wide that almost nobody could be read as a maniac against it. The presumed-aggressor line stays too.
- Where people's average lies past an edge, a stranger is read as past it almost from his first hands.
- Every opponent alike: no identity input. No random draw, no database read, no boot work.

Off (unset, false, a truthy non-boolean): the same envelope object as before.

## Receipts

`omaha_opponent_people_averages_read` (the decision read at least one people average); per-hand rule receipt `omaha_opponent_people_averages_decided` (the decision it was read by). Neither says an action changed: that is read by replaying the option off and on.

## Prior anchor

- Baseline: the brain as it runs today, with the averages measured on Horses.
- Population weight: the engine's own, unchanged (six hands of weight in the exploit read; each reader's own elsewhere).
- Own record: read exactly as before; the averages are what it is read beside.
- No unshown cards: public actions only.
- Table: `server/src/engine/HorseOpponentPeopleAveragesOmaha.json` (31,219 hands, 66 people), Nov 7 to Dec 21, nobody above a fifth of a cell.

## What Was Measured Before The Window (not the grade)

- PLO4 and PLO5 cash, one hand in four of 21 days (Dec 1 to 21; 9,231 decisions, off arm as recorded in 0.822): 365 decisions differ, 70 a day in all hands (PLO5 62, PLO4 7). Calls that become folds 6.7 a day, folds that become calls 8.4.
- First changes of a hand 59 a day, 18 people. ONE PERSON IS IN 85% OF THEM, 95% in PLO5; without that person 9 a day.
- Flag off: 0 of 34,254 replayed decisions differ (`scripts/ops/horse-flag-off-check.sh`, set full). On costs about what off costs (ratio 1.0 at a real node; the law's limit is 2).

## Grade Plan

`pooled42/RUN-GRADE.sh` judges calls that become folds and nothing else: hands from Dec 28 to Jan 24 Central, collected week by week, read once from 2027-01-25. It needs 30 such changes facing a person by 12 people; under that it answers NOT JUDGED, never a pass. It does not judge check against bet, sizes, raise against call or folds that become calls, and says so. The one-person bar belongs to this option alone: with the person who gives most of the changes left out, the bound has to hold; under 12 people it does not go on.

## Tests

`server/src/engine/aStrangerIsGuessedToPlayLikePeople.law.test.ts` and `tests/the-averages-fit-counts-people-only.law.test.ts`.

## Replay

- Replay: NOT RUN (the audited sets hold no opponent record as of the decision, and this option changes only what is read beside that record; the memory-on replay of recorded decisions is under What Was Measured)

## Evidence rows

Evidence NOT MET: nothing has been graded. The option stays OFF.

## Off Status

- Off status: booked 2027-01-25. pooled42/RUN-GRADE.sh: calls that become folds; check against bet needs another instrument.
