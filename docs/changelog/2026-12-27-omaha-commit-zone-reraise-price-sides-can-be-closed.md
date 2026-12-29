# 2026-12-27: three settings can close one side each of the Omaha commit-zone re-raise price (all default OFF)

`omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` is graded out of position, in PLO5 and in PLO6 each on its
own. Three new settings, default OFF and switchable live, make the price stand aside on one of those sides:
`omahaTournamentCommitZoneReraisePriceStandsAsideOutOfPosition`, `omahaTournamentCommitZoneReraisePriceStandsAsideInPlo5`
and `omahaTournamentCommitZoneReraisePriceStandsAsideInPlo6`. A closed side is decided as before the price option;
the other sides are untouched; with the price option off the settings do nothing. Nothing changes until one is
switched on. Root cause: `docs/horse-root-causes.d/omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md`.
