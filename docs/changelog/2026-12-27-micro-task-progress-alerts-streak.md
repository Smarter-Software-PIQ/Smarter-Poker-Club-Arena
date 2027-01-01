# 2026-12-27 — Micro Task progress rows and streak pill read the Hub feed

Started Micro Tasks now show Diamonds already credited and the partner's remaining time when the World Hub feed sends them. A started task with no published day window says No Deadline Listed. The streak pill names the next daily Diamonds and the next milestone bonus only when the feed sent those amounts.

The client copies `creditedDiamonds`, `timeLeftWords` and `deadlineListed` from each in-progress row, and copies `nextDailyDiamonds`, `nextBonusDiamonds` and `nextMilestoneDays` only when the streak object actually carried them. Invented zeros would have broken the existing `toEqual` streak fixtures and would have told a player a clock the partner never published.

Payment rules stay as they are: $1 = 100 Diamonds, a single reward of 5,000 or more waits seven days, and a screen-out consolation stays at 500 a day. The client lists only screened offers and never invents a postback.

World Hub PR: https://github.com/Smarter-Poker/Smarter-Poker-World-Hub/pull/4944
Incident: micro-task-progress-alerts-streak
