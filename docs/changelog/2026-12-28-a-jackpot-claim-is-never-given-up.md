# A jackpot claim is never given up (2026-12-28)

At 9:59 PM Chicago on December 27 a hand in the NLH 0.50/1.00 Lightning game hit a 700 chip mini
jackpot owed to six players. The platform had just frozen for the 10 PM cutover, so the payout waited,
as it should. Every retry was refused because a recipient's seat was held by his next Lightning hand,
and after 25 the claim was never read again.

PR 14888 removes the refusal. That alone could not pay these players: a claim at 25 attempts was
outside the retry's own query, so it stayed unpaid after its cause was gone.

**Now.** At 25 attempts a claim is reported, once, and is then tried every hour until it is paid. The
payout is idempotent on pool, table and hand, so trying again cannot pay twice.

Pinned by `server/src/services/FeeReconcilerRedrivesJackpots.test.ts`.
