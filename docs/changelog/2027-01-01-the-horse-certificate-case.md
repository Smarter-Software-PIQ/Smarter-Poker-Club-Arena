# The Horse Case Of The Club Certificate

2027-01-01. `scripts/ci/standalone-club-horses-case.mjs` is the live proof of "an owner of a club outside every union can turn on Horses". In the standing test club the owner opens a 0.05/0.10 game and turns Horses on with a limit of 30 chips, one player sits down alone, a Horse joins, three hands are dealt, the owner turns Horses off, and every chip is back in the bank or retired as rake. It reads the limit two ways: the owner's own figure at every look, and the ledger leg by leg.

It is not wired into the certificate yet. When it is, `putHorsesAway` belongs at the start of emptying the standing club, so a run that died with Horses on never leaves chips out.

The emptying of the standing club now reads only current members: a borrowed Horse keeps an ended, empty record, and that record would otherwise have stopped every later run with "somebody else is a member of the standing club".
