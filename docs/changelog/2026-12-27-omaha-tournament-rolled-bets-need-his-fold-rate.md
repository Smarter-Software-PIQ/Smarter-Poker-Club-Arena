# 2026-12-27: an Omaha tournament Horse can refuse a rolled bluff or thin bet into a player who does not fold (default OFF)

In tournaments a Horse's turn and river bluffs and thin bets come from a frequency table and a dice roll that reads
nothing about the opponent. New option `omahaTournamentHeadsUpBetNeedsHisFoldRate` (default OFF, not graded): PLO4/PLO5
tournaments, turn and river, one opponent left: a bet that came from the roll is made only if it is worth more than
the check at this opponent's fold rate to a bet of that size; otherwise the Horse checks. With no answer on record
anywhere no fold is credited. It only restrains: no bet is added, no size changes, value bets are never asked. Root
cause: `docs/horse-root-causes.d/omaha-tournament-bluffs-were-a-table-and-a-dice-roll.md`.
