---
group: Tooling
options: []
kind: process
guards: [tests/the-engine-emit-is-batched.law.test.ts, tests/server-dockerfile-smoke-ci.law.test.ts]
---

### The engine image build held the whole engine in memory to write one file at a time (sweepH, 2026-12-25)

- Symptom: main sat about 6 MiB under the fixed 1,024 MiB ceiling of the engine image emit, and #14475 went over it. The next engine pull request of any lane could have failed its image build for its size alone.
- Why: `tsc --project tsconfig.emit.json` is one program. It keeps the text and the syntax tree of all 1,543 files (35 million characters, over 3 million nodes) until the last file is written, so the need grew with every engine line. It was answered three times by giving it more room or fewer files: 512 to 1,024 MiB (2026-10-09), 1,024 to 1,152 MiB with the ceiling at 1,024 (2026-12-16, nine days of room), and files dropped from the project one by one.
- How it stayed hidden: the ceiling check spoke only when it refused. Nothing said the room was going.
- Measured before the fix (Node 22.23.3): the emit asks nothing of the other files. The project sets noCheck, noResolve and isolatedModules, so a file's JavaScript depends on that file alone.
- Fix: `server/scripts/emit-engine.mjs` emits the same project with the same compiler and the same emitter, at most 1 MiB of source a batch (36 batches). All 1,542 files written are byte for byte those of `tsc`. The smallest heap it finishes in is between 130 and 150 MiB (it was about 1,020), the peak at a 512 MiB limit 186 MiB, and it takes 8.6 s. The need is now the largest batch, which one very large file sets, not the engine's size. The ceiling and the Dockerfile heap are unchanged.
- Not done, because the need no longer exists: dropping more modules from the project and rewriting comments to one-byte characters (together about 4 MiB for six modules and five files, measured for #14475), and moving generated tables out of TypeScript (not measured). Each would touch files the policy hashes cover.
- Warning before refusal: `scripts/ci/engine-emit-heap-headroom.mjs` runs the image's own command at 512 MiB first. Over that the pull request still passes, with a GitHub warning that names the three things that can make a batch large and what to do about each. Over 1,024 MiB it refuses, as before.
- Guard: `the-engine-emit-is-batched.law.test.ts` (batches write what one program writes, on a project with imported types, enums, re-exports and JSON; a syntax error, a missing output and a project whose files depend on each other are refused; the engine's project is independent file by file); `server-dockerfile-smoke-ci.law.test.ts` (the image never goes back to one `tsc` program); and on every engine change the hosted containment job compares every file of the built image with the full type-checked build.
