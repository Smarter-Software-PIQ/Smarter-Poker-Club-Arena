# knockout-evidence-before-the-locks

Production Alerts fleet, PRIMARY run 2027-01-01T10:04Z. Read-only evidence from production. Alert row 467018. Third part of `tournament-finish-blocks-others`, after #15641 and #15687.

## What players saw

Prime Time Free Buy finished at 05:25:32Z on January 1. `postgres_logs` names who waited on the finish:

- a mystery bounty pick, 7,958 ms, then it failed at its 8 second limit
- a mystery bounty reveal, which failed the same way
- a login streak call, on a `profiles` row
- hand statistics, 7,225 ms on `player_stats`
- a table status change, 2,497 ms on `clubs`

The same wait came back at the 100 Chip Mystery Bounty, 06:38:44Z: a pick waited 2,053 ms. The log records waits over one second. In these windows it has none by the finish itself.

## The step

From first place paid to the next debt booked took 4.31 s at Prime Time. About 1.65 s of it is the prize writes of #15687 (551 writes at 3 ms). The rest is in `fn_mystery_bounty_settle`, before it pays the one open award.

`fn_bounty_candidate_completion_status_v1`, called three times in a row at 10:20Z on January 1:

| event                   | knockouts | already recorded | first    | second | third  |
| ----------------------- | --------- | ---------------- | -------- | ------ | ------ |
| Prime Time Free Buy     | 1,266     | 118              | 4,220 ms | 587 ms | 582 ms |
| 100 Chip Mystery Bounty | 372       | 35               | 1,086 ms | 182 ms | 183 ms |
| 10 Chip Mystery Bounty  | 231       | 19               | 620 ms   | 105 ms | 105 ms |
| Midnight Free Buy       | 1,816     | 1,816            | 30 ms    | 6 ms   | 6 ms   |

For each knockout not recorded it reads the committed hand, its settlement key and its full history. The finish asks twice, once in the mystery settlement and once in the bounty pool close.

## What the change does and does not do

The request before the finish took 93 ms at Prime Time and the finish began 32 ms after it, so evidence read there is still in memory.

- The finish takes about as long in total. Other players wait less.
- How much less is inferred: up to the difference between the first and second reading. It was not timed on a finish.
- Each proof under the locks still costs its second-reading time, twice.

## Still open

Keeping the proof of a knockout once it is made would end the repeat reading. That changes what counts as evidence for a payment, so it belongs to the tournaments lane.
