# River Squeeze

The dealer publishes a single deadline on the fifth card of a tabled all-in runout. Every eligible viewer can reveal independently until that instant. The engine never waits for a gesture or a browser. There is no gesture message to the dealer. Preferences, practice and animation errors cannot change a contribution, payout, rake or jackpot.

## Compatibility

| Situation                                                                   | Board behavior                                                                                                                                                     |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cash, tournament and final table, one board                                 | An eligible player can peel the river after betting closes.                                                                                                        |
| Hold’em (NLH, FLH), short deck, Pineapple and Crazy Pineapple after discard | Compare each possible river using the variant’s hand rules.                                                                                                        |
| Omaha with four, five or six cards                                          | Use exactly two hole cards and three board cards.                                                                                                                  |
| PLO8 and FLO8                                                               | Compare both halves including a new qualifying low.                                                                                                                |
| Main and side pots                                                          | Compare the viewer’s share in each contested pot. If claimant data is incomplete, check all possible opponent subsets and use exact dealer equity where available. |
| Caller with chips behind                                                    | Eligible once the all-in hands are tabled and nobody can bet.                                                                                                      |
| Winner, drawing dead or guaranteed chop with fixed shares                   | Show the ordinary river when the outcome is proved fixed. A live side pot can preserve eligibility.                                                                |
| Folded player, spectator, inactive table, break, multi-run or bomb pot      | Ordinary runout. No personal hold.                                                                                                                                 |
| Unknown rules or incomplete cards                                           | No guessed lock. Require evidence of a tabled runout.                                                                                                              |
| Turn, ordinary betting, history or replay                                   | No interactive peel.                                                                                                                                               |
| Interrupted or expired deadline                                             | Show the original card. A reload cannot add time to a dealer-stamped river.                                                                                        |
| Player switch disabled, Instant or no VIP/session right                     | Ordinary river.                                                                                                                                                    |
| Practice                                                                    | Local sample only. No seat, game action, chip balance or server deal.                                                                                              |

The account switch follows the signed-in player. Edge, guide, speed, sound and vibration are device preferences with per-table overrides. Quick and Dramatic affect movement within the same three seconds. The original selected deck supplies the final board card.

## Emergency control

Platform administrators can use River Peel Diagnostics in the engine dashboard. Confirm the desired state. A stale revision cannot overwrite another change. Active tabs share one check per minute and refresh on return to the foreground. An unavailable control falls back to the ordinary board. The global setting leaves account preferences intact.

## Verification

Run the focused presentation, gesture, practice, account, deadline, outcome and control tests and the two-browser visual regression. The live certification uses the reserved private cash fixture in scripts/ci/certify-rabbit-hunt.mjs with --river-peel. Check that the running dealer and client contain this change first. The fourth participant folds. Two unequal all-ins and a covering call create a main pot and a side pot. A fifth viewer observes. The second deal measures cadence. Pause before the final fold and require exactly two completed hands, a closed table, a reconciled jackpot receipt and retired accounts.

The report lists the number of eligible players out of three. Zero eligible players provides ordinary-board evidence only. With one or two, the report checks the individual release times and any required overlap, while three-way coverage remains unknown. Three-way certification requires all three held gestures to overlap, all three automatic releases within 150 ms of the three-second target, and the correct original card for all five viewers. Missing observations or a missing eligible gesture fail the check.

A fresh shuffle may produce fixed shares. Record the actual eligible count, preserve any missing coverage as unknown and never redeal to obtain a preferred result.
