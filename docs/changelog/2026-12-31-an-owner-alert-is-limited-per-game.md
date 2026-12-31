# An owner alert is limited per game and tried in silence first (2026-12-31)

**What the owner saw.** "Tournament Is Frozen" at 1:57 and 2:09 AM Chicago for PLO4 Heads-Up 2 and 5. Both had finished minutes earlier.

**Why the limit was wrong.** The anti-flap rule counted pages per kind of alert. After three in 24 hours it held every frozen tournament for six hours, including one he had never heard about, and the two false pages had already used two of the three. The per tournament rule sat behind that check, and it remembered only the last tournament, so two taking turns could page every time. `PokerSettlementBlocked` had the same limit. Replaying its history, four separate spells on November 17 and 18 would have been held whichever games they stopped.

**Why a wrong alert reached him at all.** An alert name was sent to him from the minute a migration mapped it, and nobody had tried it on a finished game.

**The fix (20261231162055).** Pages are recorded in `smarter_private.ca_owner_pages`, and the limits read them per game. A page about a tournament that had already ended counts for nothing, by rule; no counter was reset. A new alert name runs 24 clean hours for the agents only. The route is silent for a game that is over, a game still waiting for its players, and a count that is already back to zero.

**What keeps it fixed.** `tests/fixtures/owner-alert-matrix.json` has one row for each of the 39 names that can reach him, and the names are read from `fn_ca_owner_page_kind` itself. Two are listed as gaps: money incidents and `TournamentStopNotSettled` have no test of their producer in every normal state. The weekly drill checks the limit, the silence and the trials on the live route.
