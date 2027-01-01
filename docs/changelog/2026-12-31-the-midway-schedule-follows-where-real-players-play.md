# The Midway schedule follows where real players play (2026-12-31)

Owner, 2026-12-31 13:36 Chicago, after a 14 day audit of which Midway tournaments real
players enter: "go ahead and do all of these suggestions except for adding more sit n go's ...
Adjust any and all guarantees as you see fit. and if you wanted to add in any smaller tournaments
throughout the day (when most humans are present) that is up to you to do."

## What the audit read

Completed Midway events, 2026-12-17 to 2026-12-31. A real player is an account not flagged as a
Horse.

- 207 real players entered a tournament. 170 played a Free Buy; 65 paid into an MTT.
- Paid entries sit at 5 to 15 chips and in the Nightly 35K (3.8 real players a night).
- 165 Nightly 35K satellites ran; 34 had a real player. 152 satellites into the 100 Chip Mystery
  Bounty ran; 8 had one. 54 into the Sunday 200 ran; 3 had one.
- The 100 Chip Mystery Bounty drew 5 real entries in 13 nights. The 40 Chip Bounty Freezeout drew 4
  in 14 and averaged a 1,179 pool on a 1,500 guarantee.

## What changed

Migration `20261231194149_the_midway_schedule_follows_where_real_players_play.sql` edits
`fn_ca_midway_weekly_catalog()`; the board rows follow through the board trigger.

| Series                                | Before                    | After                                         |
| ------------------------------------- | ------------------------- | --------------------------------------------- |
| Nightly 35K Satellite 5 (two feeders) | 12 starts a day           | 6: 09:15, 10:45, 13:15, 16:15, 19:45, 21:45   |
| 100 Chip Mystery Satellite 15         | 12 starts a day           | 2: 13:45, 22:45                               |
| Sunday Deep Stack Satellite 25        | every day 11:15           | Friday, Saturday, Sunday                      |
| Sunday Deep Stack Satellite 30        | every day 17:45           | Friday, Saturday                              |
| 100 Chip Mystery Bounty (NLH)         | every night 21:00         | Saturday 21:00, 40,000 guaranteed             |
| 40 Chip Bounty Freezeout              | every night 20:00         | retired                                       |
| Dinner Break PLO (PLO4)               | Monday, Tuesday, Thursday | retired                                       |
| Sunrise Bounty, Happy Hour Bounty     | five days                 | every day                                     |
| Lunch Rush (NLH Deep)                 | Friday, Saturday          | Monday to Saturday                            |
| 10 Chip Mystery Bounty (NLH)          | new                       | Sunday to Friday 21:00, 1,000 guaranteed      |
| 20 Chip Bounty (NLH)                  | new                       | every day 18:30, 1,000 guaranteed, rebuys     |
| Night Owl Turbo (NLH)                 | new                       | 23:00 except Monday, 5 chips, 500 guaranteed  |
| 3 Chip Turbo (NLH)                    | new                       | every day 09:30, 13:30, 22:00, 300 guaranteed |

Active series 24 to 25, weekly starts 265 to 176, weekly guarantees 619,250 to 392,050. No two
events share a start.

## What did not change, and why

- The Sunday 200 Deep Stack stays. Seats and satellite tickets are already sold into it; only its
  satellites move to the weekend.
- An occurrence already posted keeps its terms and runs. Nothing is cancelled and no chip moves.
- The Nightly 35K satellite guard still refuses turning a feeder off or taking it off a day. Its
  floor of six starts each is two each by this order; the migration verifies six between them.

## Proof

`tests/unit/midwayScheduleFollowsRealPlayers.pg.test.ts` runs the migration in PostgreSQL against
production's catalog as read that day (`tests/fixtures/midwayWeeklyCatalog.2026-12-31.json`).
`tests/the-nightly-35k-satellites-stay-on.law.test.ts` pins the feeders.
