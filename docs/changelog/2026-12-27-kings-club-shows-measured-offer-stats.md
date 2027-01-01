# 2026-12-27 - Kings Club shows measured offer stats

World Hub is adding measured and partner time and success fields to the Earn Diamonds feed. Kings Club Micro Tasks now read those fields when they are present, and keep today's silent fallbacks when they are not.

| What the player sees                                   | When                                                     |
| ------------------------------------------------------ | -------------------------------------------------------- |
| The server `timeLabel`, including `Partner: 12 Min`    | The feed sent a label                                    |
| A measured time, without calling it a partner estimate | `timeSource` is `measured`                               |
| No time                                                | `timeSource` is `unknown`, or nobody stated minutes      |
| The server `successLabel`                              | The feed sent a non-empty label                          |
| No success rate                                        | The label is missing; payout is never turned into a rate |

Highest Pay still sorts by advertised `payoutDiamonds`. Recommended stays the server order (`serverRank`). Payment, launch, iframe and screening rules are unchanged. Missing figures are never filled in.
