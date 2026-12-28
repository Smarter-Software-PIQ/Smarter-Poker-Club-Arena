# A migration name takes seconds (2026-12-28)

`scripts/new-migration.mjs` started one git process for every remote branch, including branches the clone had
never fetched and so could not read. In a fresh clone that was 1,509 processes: 17 minutes before the file
existed, with no answer from any of them and nothing said about it. It now reads the fetched branches only and
prints how many it did not read. The same command took 3 seconds. CI still refuses a version two branches share.
