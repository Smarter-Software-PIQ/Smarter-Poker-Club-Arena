# A Busy Club And A Crossing Club Can Be Played Again (2027-01-02)

Two harnesses that run on a throwaway copy of production's schema, never on production.

**`scripts/dev/busy-club/run.py`** invents one standalone club (1,201 members, 30 agents, 60 open tables, 363,802 ledger
rows, 8 weeks of hands, 1,503 events), plays the 55 reads its pages make as its owner, and compares two runs by the
blocks they touch. It found the five reads that asked one question per row, and the audit log that read a club's whole
history.

What it says today, slowest first, before those fixes:

| Read                        | Time         | Blocks  | Why                                                                       |
| --------------------------- | ------------ | ------- | ------------------------------------------------------------------------- |
| Club Data snapshot, 8 weeks | 2,541 ms     | 324,657 | adds up every player-day asked for; 439 ms over a week                    |
| Rake snapshot, 8 weeks      | 1,453 ms     | 48,155  | the same; 340 ms over a week                                              |
| Club Data screen, 8 weeks   | 1,128 ms     | 83,330  | the same; 146 ms over a week                                              |
| Tournament leaderboard      | 1,010 ms     | 441,994 | one question per entry: fixed, 78 ms                                      |
| Club Data games, 8 weeks    | 946 ms       | 211,861 | counts each visible game's players one game at a time; 158 ms over a week |
| Cashier, one page           | 212 ms       | 96,199  | one question per member: fixed, 56 ms                                     |
| Cashier, sort keys          | 201 ms       | 81,007  | the same: fixed, 52 ms                                                    |
| Player report               | 160 ms       | 41,474  | the same: fixed, 109 ms                                                   |
| Cashier, whole roster       | 143 ms       | 47,343  | the same: fixed, 48 ms                                                    |
| Every other read            | under 135 ms |         |                                                                           |

**`scripts/dev/union-journey/run.sh`** plays a standalone club through four weeks: alone, into a union, a raked week there,
out, alone again, with Monday's own payout rounds after each. Every chip is counted at each step and each week's rake must
be in one book. It needs the migrations of #15852 and runs in about half a minute.

Both say in their own text what they do not prove. The journey does not play tournaments, Spins, jackpots, Diamond games,
Lightning, leaderboards or invites, and stands in for the weekly books' certification.
