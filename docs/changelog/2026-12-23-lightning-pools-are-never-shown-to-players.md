# 2026-12-23 — Lightning pools are never shown to players

Owner ruling, Dan, 2026-12-23 00:08 Central: "remove any thing that displays any thing about lightning pools. that was an internal thing, and not a forward facing prompt for users. remove it completly."

- Removed: the Prime Time banner on the home page and club lobby with its two alert switches; the 5 PM peak-alert prompt and the other-pool button at the table; the "Live Lightning Pools Running Now" list on the entry page; the pool status word (HOT, THIN, BUILDING) on the lobby card; the words "Lightning Pool" on every player screen.
- `lightningPrimeTime.ts` and the banner are deleted.
- `20261223062500` unschedules `lightning-prime-time-live-alert-5m`, the push alert whose body was each pool's player and table count. Roster 207 -> 206.
- Unchanged: the games, their schedule and targets, joining from the lobby card, Auto Top-Up, Last Hand, and the staff readings.
