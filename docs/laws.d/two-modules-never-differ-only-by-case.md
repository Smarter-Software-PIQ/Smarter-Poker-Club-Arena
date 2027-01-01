# tests/two-modules-never-differ-only-by-case.law.test.ts

Two TypeScript modules under `src` never have the same path once letter case is ignored. `TournamentStartHere.tsx` beside `tournamentStartHere.ts` stopped esbuild on every system and sent a Mac's TypeScript and development server to the wrong file, while production's build on Linux passed.
