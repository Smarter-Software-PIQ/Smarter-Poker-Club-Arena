# A terms change never locks players out (2026-12-23)

Between about 10:18 and 10:58 UTC nobody could accept the Club Arena terms. The database moved to the December 23
revision before the client that sends it was published, and `fn_ca_accept_terms_revision` accepted exactly one revision.
Three signed-in players are known to have been refused. No alert fired.

The function now accepts the current revision and the one before it, records the one the player was shown, and never
replaces a newer acceptance with an older one. The next revision must keep its predecessor in the function;
`tests/a-terms-change-never-locks-players-out.law.test.ts` fails otherwise.
