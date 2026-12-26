# holdemTournamentOpponentAveragesComeFromPeople: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). **Evidence NOT MET (not graded).** Its bars were written and hashed before the option code, the amendments before any hand of a window was read: lane record `pooled42/BARS-E.md` (sha256 `71b080435c5eba7fe30114b3a2cbc17ecaa481fbe8515339049e7c60a7d1a122`), `BARS-E-AMEND-1.md` (sha256 `c3d303c4b5005c5cb02d96f46e4c9eb36f5af978358f24d4327e44976f3cb90c`) and `BARS-E-AMEND-2.md` (sha256 `6da0549b6da27e6a0a1d22fe1b1d986911c64fe676da4dc5c15e91610f9b4e07`).

Built 2026-12-25 by PLO lead-26 worker pooled42. Owner, 2026-11-26: "the stats need to be used against human players, not horses". That order is why it exists; it goes on when it is shown to do no harm. Root cause and guards: `docs/horse-root-causes.d/a-stranger-was-guessed-to-play-like-a-horse.md`.

## What It Does

No Limit Hold'em tournaments. The eight averages a decision reads about a player it does not know (hands played, hands raised, first-in raises, 3-bets, fold to a 3-bet, bet when checked to, fold to a bet, river call) are people's, by table size, instead of the averages of 1,000 Horses. Every reader of the opponent envelope takes them: prices, shrunken rates, style and tight reads. Two sister options cover the other games; no decision is in two of them.

- THE EDGES STAY MEASURED ON HORSES (ruling of lead-26, 2026-12-25). The envelope's edges are the lines past which a read acts, not averages, and people's own spread is so wide that almost nobody could be read as a maniac against it. The presumed-aggressor line stays too.
- Where people's average lies past an edge, a stranger is read as past it almost from his first hands.
- Every opponent alike: no identity input. No random draw, no database read, no boot work.

Off (unset, false, a truthy non-boolean): the same envelope object as before.

## Receipts

`holdem_tournament_opponent_people_averages_read` (the decision read at least one people average); per-hand rule receipt `holdem_tournament_opponent_people_averages_decided` (the decision it was read by). Neither says an action changed: that is read by replaying the option off and on.

## Prior anchor

- Baseline: the brain as it runs today, with the averages measured on Horses.
- Population weight: the engine's own, unchanged (six hands of weight in the exploit read; each reader's own elsewhere).
- Own record: read exactly as before; the averages are what it is read beside.
- No unshown cards: public actions only.
- Table: `server/src/engine/HorseOpponentPeopleAveragesHoldem.json` (53,368 hands, 227 people), Nov 7 to Dec 21, nobody above a fifth of a cell.

## What Was Measured Before The Window (not the grade)

- One hand in four of 7 days (4,137 decisions, off arm as recorded in 0.865): 48 decisions differ, 27 a day in all hands; first changes of a hand 24 a day, 12 people, the most frequent 43%, 14 a day without that person. Check against bet is most of it (13 a day), raise to call before the flop 4.6.
- Flag off: 0 of 34,254 replayed decisions differ (`scripts/ops/horse-flag-off-check.sh`, set full). On costs about what off costs (ratio 1.0 at a real node; the law's limit is 2).

## Grade Plan

`pooled42/RUN-GRADE.sh` judges calls that become folds and nothing else: hands from Dec 28 to Jan 24 Central, collected week by week, read once from 2027-01-25. It needs 30 such changes facing a person by 12 people; under that it answers NOT JUDGED, never a pass. It does not judge check against bet, sizes, raise against call or folds that become calls, and says so. About 0.6 calls a day become folds in tournaments, so it will most likely answer NOT JUDGED here. Prize pressure is not covered: the values are chips.

## Tests

`server/src/engine/aStrangerIsGuessedToPlayLikePeople.law.test.ts` and `tests/the-averages-fit-counts-people-only.law.test.ts`.

## Replay

- Replay: NOT RUN (the audited sets hold no opponent record as of the decision, and this option changes only what is read beside that record; the memory-on replay of recorded decisions is under What Was Measured)

## Evidence rows

Evidence NOT MET: nothing has been graded. The option stays OFF.

## Off Status

- Off status: needs a test. An instrument that can judge check against bet in tournaments; the calls and folds are read once from 2027-01-25 by pooled42/RUN-GRADE.sh.
