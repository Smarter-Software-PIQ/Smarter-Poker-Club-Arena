# server/src/engine/horseDecision/ownPublicHistoryAcrossARestart.law.test.ts

A cold (restarted) real client and worker runtime with opponent memory on makes the same decision and reads the same opponent counts whether its own public history came from a fresh read or the shared cache, with `ownPublicHistoryIsAsOfItsRead` off and on; the packet carries the delivery time off and the read instant on.
