# The bettor's own record covers raises and every hand (2026-12-13)

Horse option `omahaBettorRecordCoversRaisesAndEveryHand`, default OFF, PLO4/PLO5 cash turn and river. PLO lead-20 worker plo-horsebettor.

What it is: when a Horse faces a bet or a raise heads-up, the price reads what that bettor has shown before. Two gaps are closed, by one rule for every bettor (no person-versus-Horse test, owner rule 8):

- a raise now reads the bettor's own shown raises, the way a bet reads his shown bets;
- the record can take every hand of the last 72 hours, not only the hands a person was dealt into, from a per-game layer (in this landing nothing loads that layer: the record is the one the boot read builds today);
- a receipt says when the looked-up cell was empty.

Why: a live measurement on 2026-12-13 found the calls the over-fold fix adds against bettors with no record lose chips, most of all calls of raises. A first design keyed the price on whether the bettor is a Horse; the owner's rule forbids that, so it was not built.

State: OFF. Graded once against bars written first; the result is in `docs/horse-option-authority.d/omahaBettorRecordCoversRaisesAndEveryHand.md`. This landing (superseding #13365) carries no database function or index: only the option's register migration. The graded build's page function and index (migration `20261213215439`) and the worker's load are left out, so the option falls back to today's loading.
