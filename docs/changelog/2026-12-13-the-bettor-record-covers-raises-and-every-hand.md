# The bettor's own record covers raises and every hand (2026-12-13)

Horse option `omahaBettorRecordCoversRaisesAndEveryHand`, default OFF, PLO4/PLO5 cash turn and river. PLO lead-20 worker plo-horsebettor.

What it is: when a Horse faces a bet or a raise heads-up, the price reads what that bettor has shown before. Two gaps are closed, by one rule for every bettor (no person-versus-Horse test, owner rule 8):

- a raise now reads the bettor's own shown raises, the way a bet reads his shown bets;
- the record is rebuilt at each engine boot from every hand of the last 72 hours, not only the hands a person was dealt into;
- a receipt says when the looked-up cell was empty.

Why: a live measurement on 2026-12-13 found the calls the over-fold fix adds against bettors with no record lose chips, most of all calls of raises. A first design keyed the price on whether the bettor is a Horse; the owner's rule forbids that, so it was not built.

State: OFF. Graded once against bars written first; the result is in `docs/horse-option-authority.d/omahaBettorRecordCoversRaisesAndEveryHand.md`. The page function and its index are in migration `20261213215439`.
