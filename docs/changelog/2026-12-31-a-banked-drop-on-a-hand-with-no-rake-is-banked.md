# A banked drop on a hand with no rake is banked

A new table at 0.01/0.02 plays pots of a few cents. The 4% rake on them rounds
to nothing, while the jackpot drop is still 0.01. The hourly fee audit looked
for a rake record, which a hand with no rake never has, and raised a critical
money alert for eight hands whose drops were all in the right pool.

Migration `20261231061916` makes the audit read the pool instead for those hands. A drop
that is missing, short, doubled or in the wrong pool is still reported.
