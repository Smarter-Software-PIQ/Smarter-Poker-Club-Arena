# A Test That Lists Its Own Folder Is Chosen

**Seen.** #15706 merged at 10:07 AM Central with every required check green. From 10:08 AM every engine certification of main failed, seven in a row, on `aSatelliteExclusionReadsTheEventsOwnStatement`. #15721 corrected that law at 11:12 AM.

**Cause.** The law reads every engine file with `readdirSync(__dirname)`. CI picks the tests a change can break by the files and folders each test names, and this one named nothing. #15706 changed the engine and ran 3,233 engine tests, not this one. Six others were missed the same way. The repair of 467097 this morning covered tests that run `git ls-files`.

**Fix.** `affected-tests.mjs` now reads a test that lists the folder it sits in as listing that folder, whether by `__dirname`, `import.meta.dirname` or a constant that holds it.

**Cost.** One or two more tests for an engine change; no measurable time.
