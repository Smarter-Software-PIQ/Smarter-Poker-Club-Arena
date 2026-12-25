# A test never writes into the real source tree (2026-12-24)

The required client check of #14391 failed on a file that no change contained. One law wrote
`server/src/testing/zzUnknownReader.test.ts` into the real tree, ran it and deleted it. Another law, running at the same
time, listed `server/src`, then opened the file after it was gone.

The first law now runs its probe in a temporary copy of the test setup. Any pull request could have failed this way.
