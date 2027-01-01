# A Spin board no real player enters can be retired

2026-12-31. Lane: tournaments. Engine change (live at the next cutover), inert until a setting is published.

## The order

The owner was shown a fourteen-day audit of real players in Midway Union and told that retiring a Spin board
reverses his 2026-11-22 ruling ("THERE SHOULD BE EVERY OPTION OF SPIN AVAILABLE AS 0 OF 3 FOR HUMANS TO SIT DOWN
AND PLAY"). He answered: "FULLY BUILD, FIX AND ENHANCE ALL OF THESE".

## Measured (production, read-only, 2026-12-03 23:18 UTC to 2026-12-31 23:10 UTC, Midway house board)

Rule: a board with zero real entries in 28 days is retired; anything a real player entered stays. A real player
is a profile where `is_horse` is not true. "Real entries" counts `tournament_players` rows; "seats" counts every
`table_seats` row a real player ever held on the board's tables, which also catches an entry that was withdrawn
before the game started (an unregistration deletes the `tournament_players` row). The decision uses seats.

Totals: 1,460 boards created, 1,270 completed, 125 cancelled, 64 open, 1 running.

| Board (T = Turbo, D = Deep Stack) | Boards | Completed | Cancelled | Real entries | Real players | Real seats | Horse entries |
| --------------------------------- | -----: | --------: | --------: | -----------: | -----------: | ---------: | ------------: |
| NLH 1 T                           |     21 |        17 |         3 |            5 |            4 |          7 |            47 |
| NLH 1 D                           |     22 |        18 |         3 |            6 |            5 |          9 |            48 |
| NLH 2 T                           |     27 |        26 |         0 |           10 |            8 |         10 |            68 |
| NLH 2 D                           |     21 |        17 |         3 |            4 |            4 |          6 |            48 |
| NLH 3 T                           |     32 |        28 |         3 |           13 |            5 |         14 |            74 |
| NLH 3 D                           |     22 |        18 |         3 |            6 |            6 |          8 |            49 |
| NLH 5 T                           |     30 |        24 |         5 |           17 |            7 |         19 |            60 |
| NLH 5 D                           |     24 |        21 |         2 |            8 |            8 |          9 |            57 |
| NLH 10 T                          |    105 |       100 |         4 |           90 |            8 |         90 |           216 |
| NLH 10 D                          |     50 |        47 |         2 |           30 |            6 |         32 |           111 |
| NLH 20 T                          |     47 |        43 |         3 |           34 |            4 |         35 |            97 |
| NLH 20 D                          |     23 |        21 |         1 |            7 |            6 |          7 |            57 |
| NLH 50 T                          |     17 |        15 |         1 |            2 |            2 |          2 |            44 |
| **NLH 50 D**                      |     21 |        18 |         2 |        **0** |            0 |      **0** |            57 |
| NLH 100 T                         |     21 |        15 |         5 |            1 |            1 |          1 |            51 |
| **NLH 100 D**                     |     26 |        23 |         2 |        **0** |            0 |      **0** |            71 |
| PLO4 1 T                          |     25 |        22 |         2 |            4 |            4 |          4 |            65 |
| PLO4 1 D                          |     25 |        23 |         1 |            6 |            6 |          6 |            65 |
| PLO4 2 T                          |     19 |        16 |         2 |            5 |            5 |          5 |            46 |
| PLO4 2 D                          |     21 |        19 |         1 |            2 |            1 |          2 |            56 |
| PLO4 3 T                          |     17 |        16 |         0 |            3 |            3 |          3 |            45 |
| PLO4 3 D                          |     20 |        19 |         0 |            9 |            4 |          9 |            48 |
| PLO4 5 T                          |     21 |        17 |         3 |            2 |            2 |          2 |            53 |
| PLO4 5 D                          |     21 |        16 |         4 |            4 |            4 |          4 |            49 |
| PLO4 10 T                         |     12 |         9 |         2 |            1 |            1 |          1 |            29 |
| PLO4 10 D                         |     23 |        21 |         1 |            4 |            3 |          4 |            61 |
| PLO4 20 T                         |     22 |        19 |         2 |            3 |            3 |          4 |            56 |
| PLO4 20 D                         |     26 |        24 |         1 |            3 |            3 |          3 |            70 |
| PLO4 50 T                         |     19 |        17 |         1 |            1 |            1 |          1 |            52 |
| PLO4 50 D                         |     20 |        17 |         2 |            1 |            1 |          1 |            52 |
| **PLO4 100 T**                    |     21 |        18 |         2 |        **0** |            0 |      **0** |            58 |
| PLO4 100 D                        |     21 |        17 |         3 |            1 |            1 |          1 |            53 |
| PLO5 1 T                          |     13 |        11 |         1 |            3 |            3 |          4 |            31 |
| PLO5 1 D                          |     26 |        22 |         3 |            8 |            6 |          8 |            62 |
| PLO5 2 T                          |     14 |        10 |         3 |            3 |            3 |          3 |            31 |
| PLO5 2 D                          |     15 |        13 |         1 |            3 |            3 |          4 |            36 |
| PLO5 3 T                          |     18 |        16 |         1 |            2 |            2 |          3 |            46 |
| PLO5 3 D                          |     17 |        15 |         1 |            2 |            2 |          2 |            44 |
| **PLO5 5 T**                      |     12 |        11 |         0 |        **0** |            0 |      **0** |            33 |
| PLO5 5 D                          |     27 |        25 |         1 |            5 |            5 |          5 |            71 |
| PLO5 10 T                         |     23 |        22 |         0 |            2 |            2 |          2 |            64 |
| PLO5 10 D                         |     22 |        19 |         2 |            0 |            0 |          1 |            59 |
| PLO5 20 T                         |     18 |        15 |         2 |            1 |            1 |          1 |            46 |
| PLO5 20 D                         |     21 |        20 |         0 |            2 |            2 |          2 |            58 |
| PLO5 50 T                         |     18 |        17 |         0 |            1 |            1 |          1 |            50 |
| **PLO5 50 D**                     |     25 |        20 |         4 |        **0** |            0 |      **0** |            66 |
| **PLO5 100 T**                    |     20 |        19 |         0 |        **0** |            0 |      **0** |            57 |
| PLO5 100 D                        |     23 |        21 |         1 |            1 |            1 |          1 |            64 |
| PLO6 1 T                          |     17 |        14 |         2 |            4 |            4 |          6 |            38 |
| PLO6 1 D                          |     21 |        19 |         1 |            4 |            4 |          4 |            55 |
| PLO6 2 T                          |     28 |        22 |         4 |            3 |            3 |          3 |            71 |
| **PLO6 2 D**                      |     14 |        10 |         3 |        **0** |            0 |      **0** |            33 |
| PLO6 3 T                          |     18 |        13 |         4 |            1 |            1 |          1 |            45 |
| PLO6 3 D                          |     18 |        17 |         0 |            3 |            2 |          3 |            48 |
| PLO6 5 T                          |     15 |        13 |         1 |            3 |            3 |          4 |            36 |
| PLO6 5 D                          |     18 |        16 |         1 |            4 |            4 |          4 |            45 |
| PLO6 10 T                         |     28 |        22 |         5 |            4 |            4 |          4 |            69 |
| PLO6 10 D                         |     18 |        15 |         2 |            2 |            2 |          2 |            48 |
| **PLO6 20 T**                     |     18 |        14 |         3 |        **0** |            0 |      **0** |            46 |
| PLO6 20 D                         |     27 |        22 |         4 |            1 |            1 |          1 |            70 |
| PLO6 50 T                         |     18 |        15 |         2 |            1 |            1 |          1 |            46 |
| **PLO6 50 D**                     |     13 |        10 |         2 |        **0** |            0 |      **0** |            33 |
| **PLO6 100 T**                    |     20 |        17 |         2 |        **0** |            0 |      **0** |            53 |
| **PLO6 100 D**                    |     15 |        14 |         0 |        **0** |            0 |      **0** |            42 |

### The retirement set the data gives (11 boards), and where the audit's set was wrong

The audit named PLO5 and PLO6 at 50 and 100 chips (eight boards). The data does not agree with it: three of those
eight had a real entry (PLO5 50 Turbo, PLO5 100 Deep Stack, PLO6 50 Turbo: one each) and stay, and six boards it
did not name had none. PLO5 10 Deep Stack has no finished real entry, but one real player sat on 2026-12-26 and
withdrew 23 seconds later; that is an entry, so it stays.

| Board                         | Setting key                        |
| ----------------------------- | ---------------------------------- |
| 50 Chip Deep Stack Spin NLH   | `spinBoard.retired.deep.nlh.50`    |
| 100 Chip Deep Stack Spin NLH  | `spinBoard.retired.deep.nlh.100`   |
| 100 Chip Spin PLO4            | `spinBoard.retired.turbo.plo4.100` |
| 5 Chip Spin PLO5              | `spinBoard.retired.turbo.plo5.5`   |
| 50 Chip Deep Stack Spin PLO5  | `spinBoard.retired.deep.plo5.50`   |
| 100 Chip Spin PLO5            | `spinBoard.retired.turbo.plo5.100` |
| 2 Chip Deep Stack Spin PLO6   | `spinBoard.retired.deep.plo6.2`    |
| 20 Chip Spin PLO6             | `spinBoard.retired.turbo.plo6.20`  |
| 50 Chip Deep Stack Spin PLO6  | `spinBoard.retired.deep.plo6.50`   |
| 100 Chip Deep Stack Spin PLO6 | `spinBoard.retired.deep.plo6.100`  |
| 100 Chip Spin PLO6            | `spinBoard.retired.turbo.plo6.100` |

Caveat, stated plainly: with 345 real entries spread over 64 boards, most boards have one to five. A zero on a
cheap board (5 Chip Spin PLO5, 2 Chip Deep Stack Spin PLO6) is as likely to be chance as dislike. The rule was
followed as given; each board is one key, so any of them is put back by publishing its key as 0.

## Board churn: measured, and no defect found

- Midway: 125 of 1,460 boards were cancelled without running, typically 3 to 6 a night (4.5 a day on average).
  121 of them were cancelled in the 3:00 AM Chicago hour by `fn_daily_window_close_seat_first_lobbies` (owner
  order 2026-11-03, no Spin running when the games close at 4:00). Of all 125, 23 had no entrant and 102 had one
  or two, and every entrant was refunded through `atomic_cancel_tournament` (source players 137, refunded 137,
  3,691.00 chips). The other four: two boards a real player sat at alone for about 2.7 hours until the
  unfilled-Spin expiry refunded them, and two Horse-held boards cancelled at 21:00 on 2026-12-24 whose caller
  was not traced.
- This is not a loop. A board nobody used is parked at 3:00 AM and reused at 6:00 (the 64 open boards were up to
  six days old); the engine opens a board only when its price point has no joinable game. What is cancelled each
  night is the four Horse-seeded boards and whatever else held a seat at the close. Not changed: stopping Horse
  seeding in the last ladder length before 3:00 would remove most of these, but it changes the owner's seeding
  ladder and nobody asked for it.
- Outside Midway, the release certification's clubs ("Cert RH ...", "Cert HU ...") each had 8 boards posted and
  closed within minutes when the certification club was retired (196 boards on 2026-12-31, no entrants, no chips).
  That is the release certification proving a club board opens. It is not a posting defect and is not touched here.

## Root cause: why dead boards existed and stayed

1. **Why they existed.** `SPIN_CONFIGS` (`server/src/services/TournamentRecurringService.ts`) is a cross product
   generated in code: two speeds, four games, eight buy-ins. `ensureBoardOpen` has one rule, written 2026-08-21
   and widened 2026-11-22: for every entry in the list with no joinable REGISTERING game, open one. Nothing in that
   path reads demand.
2. **Why there was no retirement path.** The only way to take a board off the list was to delete it from the code,
   and that would have left the board that was already open at 0/3 for ever, because all three existing closers
   deliberately skip it: `shouldCancelEmptyPastStartEvent` returns false for every seat-first board, the 3:00 AM
   close parks a board nobody used instead of cancelling it (so it is not minted anew every day), and
   `fn_spin_expire_unfilled` only acts on a board holding a seat. Each of those is right for a board that is
   offered; none of them knew a board could stop being offered.

## The fix

`server/src/services/spinBoardRetirement.ts` (pure) and `checkAndLaunchSpins`:

- One live setting per house board, `spinBoard.retired.<speed>.<game>.<buyIn>`, 0 or 1, **compiled 0**
  (64 keys in `engine/runtimeSettings/registry.ts`, read every 30 seconds, no cutover to change one). With nothing
  published the house is passed `SPIN_CONFIGS` itself and no extra read or call is made.
- A retired board is filtered out of what the house posts, and an open one is never given an opening Horse.
- An open retired board **nobody sits at** (a complete seat read finds no live seat and the row counts no
  player) is closed through `atomic_cancel_tournament`, the same door the 3:00 AM close and the empty-event
  cancel use: it writes the cancellation receipt and closes the table; there is no entry, so no chip moves. At
  most two per board tick, behind the maintenance freeze and the cancellation lane.
- An open retired board **anybody sits at**, Horse or person alike, is **left to finish**: it fills on the
  ordinary ladder, deals, pays and is not opened again. Chosen over cancel-and-refund because it cannot strand a
  buy-in and takes nothing from a player who has just sat down; the board keeps every exit it already had (the
  ladder, the 3:00 AM close, the unfilled-Spin expiry, each refunding through the same door). The rule reads a
  seat count and never who holds the seat (CLAUDE.md 10.5).
- If a person sits between the read and the close, the door that closes the board is the door that refunds:
  every entry is returned in full, once, and a repeated call returns the recorded receipt. Production evidence
  for that door on Spins in the measured window: 125 receipts, refunded count equal to source player count on
  every one.
- An unread seat count, an unread private-hold list, a private held copy, a satellite feeder or a started game
  closes nothing. A busy cancellation lane ends the pass and the next tick decides again from the board's row.
- Scope: the house (Midway) board. An activated owner's board is still the full list under its stake cap.

No migration, no new database function, no scheduled job.

## The pin that moved

`everyOptionOpenEmptyAndOccupancyMixed.law.test.ts` pinned the 2026-11-22 ruling as "every Spin option stays open
at 0/3". It now says every option that is not retired, with the full catalogue as the compiled behaviour
(its new section 7), and `docs/laws.d/server-src-services-everyOptionOpenEmptyAndOccupancyMixed.md` records the
owner order that moved it. New law: `aRetiredSpinBoardIsClosedAndNeverReposted.law.test.ts`.

## To turn it on (after the engine release carrying this is sealed and serving)

Publish one runtime settings version that is the CURRENT active settings plus the eleven keys above set to 1 (a
published version replaces the previous one whole; a key left out goes back to its compiled default). The serving
engine refuses a version naming a key it does not register, so publishing before the cutover is refused whole and
changes nothing.

Then read, in production:

```sql
-- 1. nothing retired is open any more (expect 0 rows within a few minutes; a row with current_players > 0
--    is a board somebody sat at, which finishes on its own and is gone by 3:00 AM Chicago at the latest)
select name, current_players, created_at from tournaments
 where variant = 'spin' and union_id = 'fade0000-0000-0000-0000-000000000001' and status = 'REGISTERING'
   and name in ('50 Chip Deep Stack Spin NLH','100 Chip Deep Stack Spin NLH','100 Chip Spin PLO4',
     '5 Chip Spin PLO5','50 Chip Deep Stack Spin PLO5','100 Chip Spin PLO5','2 Chip Deep Stack Spin PLO6',
     '20 Chip Spin PLO6','50 Chip Deep Stack Spin PLO6','100 Chip Deep Stack Spin PLO6','100 Chip Spin PLO6');

-- 2. every board the retirement closed has its receipt, and each receipt refunded everyone it found
select t.name, r.source_player_count, r.refunded_count, r.total_refunded, r.closed_table_count, r.settled_at
  from tournaments t join tournament_cancellation_receipts r on r.tournament_id = t.id
 where t.variant = 'spin' and t.union_id = 'fade0000-0000-0000-0000-000000000001'
   and t.status = 'CANCELLED' and r.settled_at > now() - interval '1 day'
 order by r.settled_at desc;
-- expect source_player_count = refunded_count on every row (0 and 0 for a board closed empty)

-- 3. the open board is 53 price points, one each
select count(*), count(distinct name) from tournaments
 where variant = 'spin' and union_id = 'fade0000-0000-0000-0000-000000000001' and status = 'REGISTERING';
```

The engine log line for each close is `Retired spin board closed: "<name>" (<id>)`; a refusal other than a busy
lane is `TournamentRecurring.retired_board_close_failed` (a log line, not a page) and that board is asked again
after ten minutes.
