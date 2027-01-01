# The First Download Has Room Again (2026-12-31)

**What happened.** On December 30 main itself reached the 320 kB limit on what every player downloads before the first screen, and unrelated pull requests failed. #15357 and #15362 brought it to 313 kB, seven under.

**Why it kept filling.** One import line in a file that every page loads brings the whole service behind it. The bus that every page uses imports the union store, to reset it at sign-out; the store imported the union pages' service for methods only a union page calls. The same shape put the training service, the full list of club operations tools, and the drawings of two windows in front of every player.

**What moved.** Measured per module on two builds with the same settings:

- `UnionService` and `UnionApiService`: loaded by the store's own methods and by the section rail on a union page.
- `ArenaTrainingController`: loaded when training starts. Its level table is `src/config/arenaTrainingLevels.ts`.
- The club operations tools: the rail asks `src/config/clubOperationRoutes.ts` whether a page is an operations page, and loads the tools only there.
- The confirm window: the queue and its host stay, the drawing loads right after the first screen.
- The tournament sign-up window: its host loads after the first screen, like the ten hosts beside it.

The first download fell by 24 kB (328.9 kB to 304.4 kB gzipped in like-for-like local builds).

**What did not move.** The live table connection (`EngineStateClient`, `EngineSocketMux`), 18 kB. The room was found elsewhere, so nothing about how a table connects or reconnects changed.

**What stops it returning.** `tests/the-first-screen-downloads-no-page-service.law.test.ts` names each import that may not come back and refuses it in the entry list and its fragments. `tests/a-question-waits-for-its-window.law.test.tsx` runs both windows through the moment before they arrive: a question waits, is shown, and is never answered yes on its own.
