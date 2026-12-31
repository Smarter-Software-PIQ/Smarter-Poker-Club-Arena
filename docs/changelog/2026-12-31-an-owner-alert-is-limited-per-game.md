# An owner alert is limited per game and tried in silence first (2026-12-31)

**What the owner saw.** "Tournament Is Frozen" at 1:57 and 2:09 AM Chicago for PLO4 Heads-Up 2 and 5. Both had finished minutes earlier.

**Why the limit was wrong.** The anti-flap rule counted pages per kind of alert. After three in 24 hours it held every frozen tournament for six hours, including one he had never heard about, and the two false pages had already used two of the three. The per tournament rule sat behind that check, and it remembered only the last tournament, so two taking turns could page every time. `PokerSettlementBlocked` had the same limit. Replaying its history, 41 alerts in four separate spells on November 17 and 18 would have been held whichever games they stopped. Stopped tables and held tournament days had it as well, and worse: one message about any table held every other one for three hours.

**Why a wrong alert reached him at all.** An alert name was sent to him from the minute a migration mapped it, and nobody had tried it on a finished game.

**The fix (20261231162055).** Pages are recorded in `smarter_private.ca_owner_pages`, and the limits read them per game. A page about a tournament that had already ended counts for nothing, by rule; no counter was reset. Alerts about the whole floor share one subject, and several stopped tables of one tournament are one message with the count. A new alert name runs 24 clean hours for the agents only. The route is silent for a game that is over, a game still waiting for its players, and a count that is already back to zero.

**What keeps it fixed.** `tests/fixtures/owner-alert-matrix.json` has one row for each of the 39 names that can reach him, and the names are read from `fn_ca_owner_page_kind` itself. Two are listed as gaps: money incidents and `TournamentStopNotSettled` have no test of their producer in every normal state. The weekly drill checks the limit, the silence and the trials on the live route.

**How many messages.** Replayed over the stopped game alerts recorded from October 30 to December 31, the old rule sends 36 messages and the new one 98 if a repeated tournament count alert is about the same games. The extra ones fall almost wholly between October 30 and November 10, when games really were stopping (up to 10 on one day instead of 2). From November 18 to December 31 the most on any day is 2, against 1. Those count alerts did not record which tournaments they were about. If every one had named a new game, the most would be 6 on a day since November 18 and 74 on the worst day before it.
