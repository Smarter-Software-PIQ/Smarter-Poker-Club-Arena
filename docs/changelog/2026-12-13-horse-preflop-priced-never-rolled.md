# Horses: Preflop Decisions Priced, Never Rolled (Ships Dark)

New Horse option `horsePreflopIsPricedNeverRolled`, default OFF: every preflop random draw (open, 3-bet and 4-bet
sizes, the PLO pot shade, the bluff, squeeze, trap and limp mixes, the Nash chart's mixed cells, the V38 call band and
the strength jitter) is replaced by a priced choice. Sizes come from the size function's own band by range expected
value and never depend on the cards; mixes take the branch of higher expected value. Nothing changes until the option is
switched on; it is graded on hands from Dec 14 first.
