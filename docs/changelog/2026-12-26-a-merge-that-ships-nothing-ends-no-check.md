# A merge that ships nothing ends no check

Alert 371597 (open since November 9) closes when a full browser sweep of production passes on one exact release. On
December 26 two sweeps passed every shard and certified nothing.

**Why.** A sweep takes about 65 minutes and every merge republishes the client, whatever it changed. The certificate asked
only whether the release number had moved. One of the merges that moved it (#14574) changed one test and one document.

**Fix.** `production-e2e-provenance.mjs`: when every file between the tested release and the live one is a test or a
document, players were served the same product throughout and the window is certified. Client and server source, scripts,
workflows, migrations and packages still supersede it, and so does a file list that cannot be read. A rollback is still
an error.

**Stays fixed.** `tests/production-e2e-provenance.law.test.ts` holds both directions.
