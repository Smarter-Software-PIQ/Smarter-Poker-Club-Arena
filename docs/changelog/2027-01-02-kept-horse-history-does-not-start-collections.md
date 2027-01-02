# Kept Horse history does not start garbage collections (2027-01-02)

**Problem.** On busy evenings each full garbage collection of the engine's main thread stops every table, for a median of
432 ms on January 1 (`2027-01-02-a-held-event-loop-names-what-held-it.md`). One finished in more than half of all 15 second
readings between 8 and 10 PM.

**One of the causes.** The main thread keeps Horse history in Buffers so that it lies outside V8's heap. V8 still counts
such memory when it decides to start a collection. At 11:17 AM on January 2 the history was 129 MB of the 161 to 204 MB of
buffers held; by 9 PM the buffers reach 540 to 660 MB (that evening figure is not split by owner).

**Measured.** On a 4-core x86 runner with the engine's own Node image, 1.1 GB kept heap, 500 MB kept buffers, three busy
worker threads, 120 s each:

| setup                                         | full collections |
| --------------------------------------------- | ---------------- |
| as today                                      | 7, and 7 again   |
| the kept buffers where V8 does not count them | 4                |
| database request bodies not kept in buffers   | 4                |
| both                                          | 2                |

**Change.** The two history caches keep their bytes in memory V8 does not count (`lib/uncountedBuffer.ts`). It is the same
amount of memory under the same limits (512 MB and 192 MB), and the second cache no longer holds the unused rest of each
compressor block. Node's `arrayBuffers` figure still includes it; `external` does not.

**No Horse decides differently.** A Horse is handed the same bytes: 3,000 histories through the real cache are equal to
the last byte, and so are 3,000 texts with quotes, emoji and broken character pairs.

**Not claimed.** The bench counts collections, not how long each holds the tables. The proof is the recorder's
`event_loop_hold` rows, one evening before this and one after.

Law: `server/src/engine/horseDecision/keptHorseHistoryIsNotCounted.law.test.ts`.
