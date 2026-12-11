# tests/the-release-request-inventory-only-reads.law.test.ts

`inspect-engine-release-requests.yml` (manual, main only) lists the engine host release request records and classifies each like `newer_release_in_flight("any")`, and its remote script never writes, moves, deletes or restarts anything.
