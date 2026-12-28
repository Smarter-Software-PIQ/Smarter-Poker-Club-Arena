# The Full Ledger Check Reads The Line That Says A Migration Needs A Live Row

2026-12-28. PLO Strategy lane. Checks only: nothing changes at a table or in the database.

A migration that names one live row cannot install on a copy that holds production's schema and no rows. The two required
rehearsals read the file's own line, `-- @rehearsal-schema-only-exempt: <reason>`. The full-size ledger check, two days old, did not:
it answered "could not tell" and stayed red for #14858, whose migration only calls two functions that exist already.

It reads the line now, for less than the others do. A file that did not install was not in the copy when the paths were played again.
So the line counts only for a file of BEGIN, COMMIT, SET LOCAL and calls with plain values. Of the 21 earlier migrations that
carry the line none is of that kind: each would still be "could not tell".
