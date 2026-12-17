# The Engine Compile Memory Does Not Grow With The Program (2026-12-17)

## What Was Wrong

The engine image compiled with one command, `tsc --project tsconfig.emit.json`,
inside the bounded image builder (2048 MiB, no swap, one CPU). That is one
TypeScript program: it parses every runtime file, keeps every syntax tree until
the last file is written, and only then exits. Its heap therefore grew with the
engine itself:

- 2026-10-09: the emit outgrew a 512 MiB heap and every release build died.
- 2026-11-24: it needed about 1001 MiB of a 1024 MiB bound; making the runtime
  project `isolatedModules` cut about 210 MiB of checker state.
- 2026-12-16: it needed 924 MiB again (1,336 files, 3.1 million syntax nodes,
  `src/engine/HorseLogic.ts` alone 254k nodes), a 600-line engine fix needed
  926, and the heap was raised to 1152 MiB with a 1024 MiB CI ceiling.

Each raise bought days. The program grows daily, so the next failure was
certain, and every raise also took memory from the bounded builder.

## Why It Broke

The memory was a property of the compile command, not of any source file. The
emit project already set `noCheck` and `noResolve`, and the runtime project
`isolatedModules`, so the output of every file depends only on that file and
the compiler options. Holding all files in one program was never needed for
the output; it only made the heap proportional to the program.

## The Fix

`server/src/build/emit-runtime.mjs` runs the same compiler with the same parsed
options over the same root files as `tsc --project tsconfig.emit.json`, in
batches of at most 1 MiB of source (a larger file alone), one program at a
time. Each batch's program is collected before the next starts. Only the
default library files and the file-system probes for package lookups are kept
across batches, as tsc keeps them once for its single program. The script
refuses to run if the project stops setting `noCheck`, `noResolve`,
`isolatedModules` or `rootDir`, or sets an option whose output spans files
(`outFile`, `declaration`, `composite`, `incremental`).

It lives under `server/src` because it decides every byte of the image's
`dist`: a change to it is a runtime change to every release matcher, source
identity and Resource CI trigger that already covers `server/src`. It is not
TypeScript, so it is not a root of any program.

`server/Dockerfile` now runs
`node --max-old-space-size=384 --max-semi-space-size=64 --single-threaded-gc src/build/emit-runtime.mjs --project tsconfig.emit.json`.

## Measurements

Main 6bdce6a5e29, Node 22.23.3, 1,367 root files, on the Mac Studio:

|                                           | tsc (before)   | Batched emit (after)                        |
| ----------------------------------------- | -------------- | ------------------------------------------- |
| Smallest heap that finishes               | 924 MiB        | 160 MiB (aborts at 144)                     |
| Peak RSS                                  | 1,125 MiB      | 526 MiB at the 384 MiB image heap           |
| Heap held between batches                 | not applicable | 42 to 78 MiB, flat from first batch to last |
| CPU time, median of five alternating runs | 14.8 s         | 13.9 s                                      |
| Output                                    | 2,708 files    | 2,708 files, byte-identical (`diff -r`)     |

The builder has one CPU, so CPU time is build time. Two details matter for it:
the compiler host is created without forced parent pointers (as tsc's is;
forcing them walks every tree twice), and single-threaded GC keeps collector
threads from competing for the one CPU. Worker threads were measured and
rejected: they cut wall time on many cores but add CPU time, and four of them
use as much memory as tsc did.

## Proof Wired Into CI

- Byte identity: `tests/operations/engine-build-resource-proof.py` builds the
  real image in the bounded builder and compares every file the image ships
  with the full typechecked CI build (`runtime emission differs from the full
typechecked CI build`). That check now proves the batched emit; no parallel
  check was added.
- Memory: `scripts/ci/engine-emit-heap-headroom.mjs` runs the exact Dockerfile
  command with a fixed 256 MiB old-space ceiling (Dockerfile heap 384, margin
  128). It fails if any batch regrows past it and names the largest files. It
  also fails if the Dockerfile compile line differs from the command it
  measures in anything but the heap.
- `scripts/ci/engine-emit-heap-headroom.test.mjs`: the compile line is the
  measured emit and never a whole-program tsc, the batching rule, and the
  refusals for every option that would make a file's output depend on another.
- `tests/engine-release-seal.law.test.ts` and
  `tests/server-dockerfile-smoke-ci.law.test.ts` read the new heap (384) and
  the new compile line.

## Hardening

The bound is now structural. A growing program adds batches, not memory; only
a single file or batch growing can raise the need, and the CI ceiling catches
that with the file named. The fix for that failure is to split the file, not to
raise the heap.
