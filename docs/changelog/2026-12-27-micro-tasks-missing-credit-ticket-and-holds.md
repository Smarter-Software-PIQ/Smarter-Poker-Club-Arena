# 2026-12-27 - Micro Tasks show a missing-credit ticket and Holds

World Hub now answers a missing-credit claim with a ticket and lists held, pending and reversed Diamonds on the feed. The Kings Club Micro Tasks screen still treated a claim as a generic report and had nowhere to show those holds.

| Fault                                           | Why                                                     | Fix                                                                                          | Guard                                          |
| ----------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| The claim button said Report Missing Diamonds   | The old words stayed after the ticket contract landed   | The button reads I Finished It But Didn't Get Paid, and the 24h / canClaimMissing rules stay | `microTasksMenu`, `micro-tasks-tell-the-truth` |
| A claim hid the ticket                          | `submitMissingDiamondsClaim` returned only ok and error | The JSON body fields ticket and ticketStatusWords come back and the screen shows them        | `earnDiamondsFeed`                             |
| Held, pending and reversed Diamonds had no list | The feed's holds array was not read                     | A Holds tab lists diamonds, title, status and unlock date from releaseAt                     | `earnDiamondsFeed`, `microTasksMenu`           |

A claim still never credits Diamonds. The client still never invents a postback, and external navigation stays App Store and Google Play listings only.
