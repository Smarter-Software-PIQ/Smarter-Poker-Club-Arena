# Each Agent Sees Who To Follow Up With Today

2026-12-25. Migration `20261225165159`.

The Agent Dashboard overview (agents) and the Agents page (owner and staff) open with **Follow Up Today**:
the reader's own promo players, at most 20, most useful first.

| Order | Reason              | When                                                                                                            |
| ----- | ------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1     | Promo expires       | At least 1 chip of it goes back within 7 days, soonest first                                                    |
| 2     | Close to the finish | The wallet's summary asks 10 or less in fees for all the chips still locked, at least 1, and some fees are paid |
| 3     | Out of chips        | Under 0.01 after playing, played in the last 30 days                                                            |
| 4     | Very low            | Under 5 chips after playing, the same limit the automatic message uses                                          |
| 5     | Not played yet      | At least 1 promo chip in the last 2 days and nothing played since                                               |

Each row says the day last played, the day of the last automatic message, and has one key that opens the
usual conversation with a suggestion the agent taps to use and can edit. Nothing is sent from the list. A
player messaged today comes back tomorrow at the earliest.

Never listed: Horses, test accounts, players at a table now, marketing or all notices off, unsubscribed,
self-excluded, cooling off, any deposit or loss limit, a player who blocked the agent or muted the
conversation.

Who may read a list: that agent, a super agent above them, the club's owner, co-owners and admins. A
player with no agent is on the owner's list.

One notice a day goes to each owner or agent whose list is not empty, 10 AM to 10 PM Chicago, on the
existing 15-minute promo job and a claimed row. Its failure is reported as `promo_job:follow_up_notices`.

Cost: the wallet's summary takes about 29 ms a player, 5.4 s for the owner's 186. The stored fee state
chooses at most 25 players to ask about, so the owner's 335 players were read in 0.39 s on production.

Until the migration is installed the screens are unchanged.
