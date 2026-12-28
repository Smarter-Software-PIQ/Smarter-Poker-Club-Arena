# A Lightning jackpot reaches its players (2026-12-28)

At 9:59 PM Chicago on December 27 a hand in the NLH 0.50/1.00 Lightning game hit a 700 chip mini
jackpot, owed to six players. The platform had just frozen for the 10 PM cutover, so the payout
waited, as it should. Every retry was then refused, and after 25 it gave up.

**Why.** Nobody sits at a Lightning hand's host table, so a Lightning jackpot is always paid to the
wallets, and all 28 before this one were. The retry did not use what the claim said. It asked who
sat at that table now, found the player who took the beat there in his own right, and tried to add
chips to a seat his next Lightning hand was holding. One refusal rolls the whole payout back.

**Now.** A retry uses a seat only if its player sat in it for the hand and still does. A seat a
Lightning hand holds is passed over for the wallet. A claim is never given up: at 25 attempts it is
reported once, and it is then tried every hour. The open claim pays itself on the first pass of the
engine that carries this.

Pinned by `server/src/services/FeeReconcilerRedrivesJackpots.test.ts`.
