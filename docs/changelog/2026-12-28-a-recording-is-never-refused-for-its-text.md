# A recording is never refused for its text (2026-12-28)

At 4:24 AM Chicago the installer refused `20261227183614` and paged that it was not installed. It
had been in production for ten hours. The file is a recording, and it sets a 30 second limit where
a new file may set 12. The installer read that rule before it asked production what it holds.

One rule already waited for that answer (the transaction shape, since November 15). Now every rule
about the text does: installed answers ALREADY-APPLIED, not installed is refused as before.
`tests/unit/applyMergedMigrationVerdict.test.ts` runs both recordings through the real installer.
