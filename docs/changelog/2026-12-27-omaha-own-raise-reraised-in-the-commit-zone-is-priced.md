# 2026-12-27: an Omaha Horse no longer has to fold its own raise on a fixed bar (option, default OFF)

Owner complaint of Dec 27: in a PLO4 heads-up Sit & Go the Horse opened the button to 180, was re-raised to 540 by a
player who kept 216 behind, and folded 360 to win 720. The fold was the fixed strength bar of the preflop commitment
zone; the same spot with the short stack on the Horse's side was priced and called.

New option `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` (default OFF, switchable live): in PLO4, PLO5 and PLO6
tournaments, inside that zone, a re-raise of the Horse's own raise heads-up in the pot is answered by the price (pot
odds, the re-raiser's stack behind, equity against his re-raise range, position). Nothing changes until it is
switched on. Root cause: `docs/horse-root-causes.d/omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md`.
