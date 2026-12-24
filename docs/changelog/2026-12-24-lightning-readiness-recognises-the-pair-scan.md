# Lightning readiness recognises the pair scan

Since December 23 the Lightning readiness check has answered `law_10_5: false`, so the operator page says `no_go` for
every game and Post-Deploy E2E fails on every release. #14159 made `fn_lightning_integrity_scan` skip pairs that include
a Horse (Dan, December 22), which means it reads `is_horse`, and readiness refuses any Lightning function that does
unless it knows it exactly.

`20261224001416` adds that one function, pinned to its installed definition, owner and grants. No game rule changes and
live pools were never affected: nothing in the engine asks this check.

The law test missed it because #14159 patched the function's text instead of replacing it. The test now reads patches.
