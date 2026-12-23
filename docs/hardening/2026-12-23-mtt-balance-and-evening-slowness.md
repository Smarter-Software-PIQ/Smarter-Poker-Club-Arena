# MTT Balance And Evening Slowness: What Broke, Why, And What Holds It (2026-12-23)

One line per fix in the first table; the reasons under it.

| What a player saw                              | Fix                    | What holds it                                                                 |
| ---------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------- |
| "Balancing Tables", a wait after a table broke | #14000, #14015         | the laws in those changes; `poker_tournament_moved_player_hands_missed_total` |
| One refused hand stopped a whole tournament    | #14040                 | its law; `engine_recovery_events`                                             |
| The Nightly 35K stopped at a blind raise       | #14071                 | `a-blind-raise-never-refreshes-every-member` (the case and the class)         |
| Hands start late around 21:00                  | #14089, #14131, #14087 | `theMainThreadDoesNoDiscardedWork`, `lib/detachPlain`                         |
| Finished fixes held out of a cutover           | #14115, #14105         | `a-rehearsal-witness-whose-seat-left-is-not-a-failed-build`                   |

## The blind raise

**Why it broke.** `member_record_table` listed `stakes` from the start, so each
blind level signalled every seated player. That was wasteful and harmless. On
December 21 #13921 made each signal heavier for a good reason, and nothing
connected the two: 0 statement timeouts in the 24 hours before, 12 in the 23
after. The raise holds the event's exclusive lane, so every hand save waited.

**Why nothing caught it.** Each change was tested on its own table and its own
event. The cost only exists at one raise times a full field.

**What holds it.** All 31 update triggers on `public.tables` and the six
unscoped guards on `public.tournaments` were read on production: no other does
work per player on a raise. A new one must state its cost in the migration.

## The evening slowness

**Why it broke.** No change did. One thread deals every hand, and work was added
to it a fraction of a millisecond at a time until about 900 hands in five
minutes filled it. Loop delay is flat to 600 hands, then climbs. The pieces
removed were each correct and each invisible alone: percentiles nobody printed,
a configuration parsed ten times per answer, reports about tables that cannot
matter, a general copier used on small records.

**Why nothing caught it.** The profiler that names such work had refused every
run since the image's start line gained flags (#14076). It then threw away its
first good sample (#14084) and charged its own start to the engine (#14133).
All three are fixed and tested against `server/Dockerfile`.

## The untested refusals

**Why it broke.** The rehearsal picks the table with the most hands. Lightning
records its hands against a table that is halted, so the busiest table on paper
was the one table with no hand to see. As Lightning grew, so did the refusals.

## Looked at and left alone

**Bounty payouts** re-check every earlier knockout under the event's shared
lane, about 0.4 s of database time each in a large free buy. Measured over four
days: 12,286 paid; past the 1,500th knockout of an event 95% are paid within
1.2 s of the bust, the slowest of all in 11 s. No table waits for one. The
check is a proof about money, so it stays.
