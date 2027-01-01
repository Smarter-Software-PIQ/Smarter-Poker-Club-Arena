# A First-In Shove Near The Money Can Weigh The Prize

2026-12-27. PLO Strategy lane. A new Horse option, `holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize`, default OFF and not
graded. Nothing is switched and no Horse plays differently.

The payout-aware push/fold option of Nov 15 (`nashPushFoldIcm`) failed one test bar: before the money it folded two thirds of the
first-in shoves Horses make today. The cause was the size of the factor it read there, nearly twice the factor in the money. This
option is its shove half alone: in the money the same factor (the part that passed its test), before the money a third of its premium.
It can only turn a first-in shove into a fold.

Its test was declared before the code (hands dealt from Dec 28 2026). Why:
`docs/horse-root-causes.d/the-payout-aware-first-in-shove-read-a-factor-twice-as-large-before-the-money.md`.
