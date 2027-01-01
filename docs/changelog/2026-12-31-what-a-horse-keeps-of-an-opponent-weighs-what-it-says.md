# What a Horse keeps of an opponent weighs what it says (2026-12-31)

**What went wrong.** The release of 7 PM Chicago on 2026-12-31 (#15537) made each opponent's record once and remembered
its decision text. The engine's live heap went from 1.0 GB to 1.8 GB, full collections began to take 570 to 790 ms
(none had passed 500 ms before), and during the 8 PM rush the dealing thread stopped for one to two seconds at a time.

**Cause.** `streamCanonicalDecisionJson` appends to a string. V8 keeps such a string as a chain of every piece appended
until something flattens it, and `[one].join('')` returns that same chain. Hashed and dropped it cost nothing; kept, a
50 KB text held about 700 KB of small live objects for each opponent. Two caches also kept up to 4,000 superseded
entries each.

**Fix.** The text is kept as its UTF-8 bytes, one block outside the collected heap. `OpponentHudStore` holds one record
and one packet entry per opponent and street, and drops anyone not seen for three minutes (`lib/recentlyUsed.ts`); the
older read cache, which the record cache had replaced, is removed.

**Measured** on real production profiles (1,100 opponents, 7,320 decisions), identical decision keys throughout:

|               | live memory added | full collection | per decision |
| ------------- | ----------------- | --------------- | ------------ |
| before #15537 | 158 MB            | 343 ms          | 4.01 ms      |
| #15537        | 863 MB            | 1,323 ms        | 2.48 ms      |
| now           | 186 MB            | 380 ms          | 1.88 ms      |

**Held by** `server/src/lib/keptImmutable.law.test.ts`, "what is kept stays small": it measures the memory a remembered
text holds, and the number of entries a store holds after many hands and after players leave.
