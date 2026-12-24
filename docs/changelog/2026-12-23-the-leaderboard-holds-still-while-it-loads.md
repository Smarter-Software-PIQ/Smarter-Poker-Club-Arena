# The leaderboard holds still while it loads

Post-deploy proof was red from #14181 on: layout shift 0.208 at 1440px (limit 0.15), and no
button called Profit. Reproduced before release with a full 50 player board: 0.41 at 1440px and
0.30 to 0.32 on phones. The live account's board was short, so the phones had looked fine.

## Causes and fixes

- **The loading board was 180px tall.** The redesign moved the scope and view controls under the
  board, so they were on screen while it loaded and thrown down when it arrived. A loading board
  now holds a screen of height.
- **The list drew no rows on its first frame.** Everything below jumped up, then down. Both lists
  now draw their first rows immediately (`initialItemCount`).
- **Prizes were 1,436px too low on a wide screen.** The board spans two grid rows beside Your
  Standing and Prizes; two auto rows shared its height between them. The rows are now `auto 1fr`.
- **A false "No Rankings Yet" frame.** The page marked rankings as not loading while it did not
  yet know the player's clubs. It now stays loading until the club list has answered.
- **Profit became Net Profit in #14185** and the live proof kept its own copy of the old name.
  Page and proof now read one list, `src/utils/leaderboardMetrics.ts`.

## Daily Missions proof

`production-daily-missions.spec.ts` still expected Claim All to pay everything owed. Since #14118
one activity cap applies (300 a date, VIP 600). The player was paid correctly; the proof was old.
It now checks what was paid against the receipt, the ledger and the cap, and that every reward held
back is named and still in the vault.

## Why it got through

The pre-merge layout case used three players and watched only the controls above the board. It now
also loads a full board in stages and reads the browser's own layout-shift score at four widths.
`tests/the-leaderboard-holds-still-while-it-loads.law.test.ts` pins each cause.

## Figures that were not real

Found while looking at the page. All four arrived with the redesign.

- **The Mon to Sun line was made up.** `StandingSparkline` picked one of three fixed shapes by
  whether the player was up, down or even. It now draws the player's own last seven UTC days
  from `player_stats_snapshots` and live `player_stats`, which row security already lets them
  read, scored the way the board scores them. No database change. A club in a union reads the
  union's shared tables too. VPIP and PFR have no stored days, so they draw nothing and say so.
- **Win Rate was not a win rate.** It is the player's share of the leader's figure, now headed
  Vs Leader. On VPIP, PFR and ROI, where it is the stat itself, it carries the stat's name.
- **Percentages were padded** to at least 4, 6 or 8. The bar keeps a visible sliver; the number
  is the real one.
- **Level 1** was shown to anyone below the loaded rows. It now says Player unless the level is known.

Pinned by `tests/a-leaderboard-figure-is-never-invented.law.test.tsx`.
