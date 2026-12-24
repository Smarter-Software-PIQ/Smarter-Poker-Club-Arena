# A hand's write carries its settings packed (2026-12-23)

Between 8 and 10 PM Central the engine's one main thread runs out of room and hands start late. One thing it does on every
tournament action is save the hand's private continuation, about twelve times a hand and 32 times a second at the peak.

Read from production: an average save was 58 KB, and 16.2 KB of it was `currentHandRuntimeSettings`, every registered
setting by name. It was copied, walked, serialized and hashed on that thread each time and parsed twice by the database,
although a hand's settings cannot change while it is played. The set also grows with every option added, so each new
option slowed every table.

The settings are now packed once per published version (3.5 KB) and that text is carried. The restored hand gets every
setting back exactly. A hand saved in full by the release before is still restored; a release from before this change
plays the rest of such a hand on its compiled defaults, as it does with nothing published.

Measured on a write shaped like production's: 0.37 ms to 0.10 ms of thread time, 13 KB less sent. At 32 writes a second
that is about 1% of the thread. It is one part of the evening load, not the whole of it.

Tests: `server/src/engine/runtimeSettings/packed.test.ts`.
