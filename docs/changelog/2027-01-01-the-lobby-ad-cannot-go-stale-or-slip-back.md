# The Lobby Ad Cannot Go Stale Or Slip Back

Dan, 2027-01-01: finish, harden, and find out why each thing broke.

| What was wrong                                      | Why                                                                                                                       | What stops it now                                                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Trivia was missing under Club Promotions            | The old strip had a close button that hid it for the whole visit, and it drew nothing when the schedule could not be read | The ad has no close button and does not depend on the schedule. The close code and its storage keys are deleted |
| The ad was too large                                | It was built 4 to 1 and only checked alone, not against the row above it                                                  | 8 to 1 is pinned, and the live lobby check measures it under Club Promotions                                    |
| A line went through the ads                         | A moving light streak and a hard band in the first lettering                                                              | No animation is allowed on the ad                                                                               |
| The first pictures went live after Dan said hold    | They were merged before he had seen them, and a later merge carried them out                                              | The approved pictures are pinned by hash. New ones need him to see them first                                   |
| Small garbled words in four pictures                | The sheet's tiny lettering was redrawn                                                                                    | Those four scenes come from World Hub's own art                                                                 |
| The magazine ad would still say December next month | The issue was written into the code                                                                                       | The ad reads the newest published issue; the painted one is only the fallback                                   |

Law: `tests/the-lobby-ad-stays-as-dan-approved-it.law.test.tsx`. Each pin was proved by breaking it once.
