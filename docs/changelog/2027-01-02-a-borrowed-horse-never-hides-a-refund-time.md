# A borrowed Horse never hides a refund time

A short event is refunded thirty minutes past its start when nobody can be sent to fill it. The question was whether a
borrowed Horse, a member of the club while it is on loan, could make a club outside a union wait instead.

**The refund: no.** The engine asks `hostPoolHasHorse`, whose pool is empty for a club outside a union. That was right
already; it now has a test. Case 15 proves the money on production's schema: with a Horse lent to a cash table both people
are paid back, and a Horse in the event itself takes its entry home to the bank by the same refund.

**What the players are told: yes, until now.** `fn_ca_short_event_notice` looked for any Horse's member row. Those rows
stay after a Horse goes home, so a club that had ever borrowed one never showed a refund time again.

**Fix.** The notice asks what the engine asks: a club outside a union waits for no fleet. A union's event, and a club in a
union, are as before (migration `20270102181104`).
