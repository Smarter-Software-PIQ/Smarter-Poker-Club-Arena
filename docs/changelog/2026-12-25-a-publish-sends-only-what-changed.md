# A publish sends only what changed

Three waits on the way from a merge to players, each with its cause.

**The copy to the origin (73 to 78 seconds).** The transfer uses `--link-dest`, so
an unchanged file should be a link to the one already served. It never was.
`rsync -a` compares and sets file times, and every build gives every file a new
time, so all 2,486 files (290 MB of artwork) were rewritten and flushed to disk
on every publish. Players paid too: the origin's ETag is made of a file's time
and size, so on December 25 a playing card last changed months ago carried that
evening's publish time and looked new to every browser. Files are now compared by
their bytes and an unchanged one keeps its time. On the real artwork: 0 of 2,486
files linked before, 2,485 after, identical bytes.

**The first job (50 to 81 seconds).** It fetched the whole history and 90,000
files from nothing. It now starts from the packs an earlier publication kept,
exactly as the build and the test runners do since #14457. It was left out then
only because #14438 has the file open; the two changes do not overlap.

**The last job (19 to 33 seconds).** It checked out 90,000 files to read about
forty. It now names what it reads. A file that is missing fails the job before
the origin is touched, and the law walks every command and import.

Nothing about what is proved before players see a bundle changed: the manifest,
the identity checks, the pool proofs and the atomic swap are the same bytes.
