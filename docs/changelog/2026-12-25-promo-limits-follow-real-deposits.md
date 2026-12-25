# Promo Limits Follow Real Deposits

**What was wrong.** One chip from an agent, even one taken straight back, ended the 0.25/0.50 stake limit, the 10x cap, the owner approval and the big-winner alert. Tournaments, spins and sit and gos were never limited. Every club and every linked account had its own 10x cap. The shared-device signal had never matched anyone, because the id it compared is minted per account.

**Root cause.** "Has he deposited?" was asked as "was there ever one deposit row?", and each limit was attached to one door instead of to the money.

**Fix.** Deposits count net of what was taken back, and the limits hold until they match the promo chips received. The entry limit (50 chips) sits in the ledger hook every tournament charge passes, so no entry door can miss it; horses, given tickets and cleared players are exempt. One cap, set by the largest club, is shared by all clubs and linked accounts (phone, email or browser; never a shared internet address alone). A player's own deposits need no payout day, no owner and no room under the cap. Players who had already deposited keep the standing they had.

**Terms.** The database accepts the December 25 words and the December 24 words. The client that shows the new words follows once this is installed.
