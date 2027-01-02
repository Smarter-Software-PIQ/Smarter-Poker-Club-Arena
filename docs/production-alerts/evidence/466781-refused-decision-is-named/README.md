# 466781: a refused Horse decision does not say what was refused

`HorseBrainDecisionRefused` fired at 2026-12-31 22:55Z on engine `e9749a11`.
`horse_error_log` holds four refusals between 22:54Z and 23:15Z:

| hand     | time (UTC) | reason       | spot                               |
| -------- | ---------- | ------------ | ---------------------------------- |
| 64004747 | 22:54:50   | policy_graph | PLO4 flop, in position, checked to |
| 64005800 | 23:06:45   | policy_graph | the same                           |
| 64006223 | 23:10:15   | policy_graph | the same                           |
| 64006845 | 23:15:10   | policy_graph | PLO4 flop (hand not read)          |

All four are on one cash table (`bbdc460d`). In the three hands read, one person
raised or re-raised before the flop and then checked it. The seat checked as its
fallback, so no chips were lost by the refusal.

## What was tried

The public state of the first three hands was rebuilt and decided 540 times
with random hole cards, the live Omaha options on and no opponent memory. No
decision changed a bet into a check in a later step. So the refused change
probably depends on what the Horse remembers about that opponent. This is not
proven. The replay's other receipt checks did not match production's, so it can
only speak about which steps ran.

## What is missing

Which step made the change. The error carried no such field, and the log dropped
the fields it did carry. 466390 stopped at the same place on a different refusal
(`reference_shape`). After this change the next row says, for example,
`policySteps: "wager_rules:bet 4.27>check"`.
