# tests/a-lightning-deal-flies-from-the-frames-it-already-has.law.test.ts

A Lightning hand whose deal waits for the engine's arrival window still flies its cards from the snapshot and private cards already on the page: TablePage evaluates the roster gate (`lightningDealAwaitsItsRoster`) on every render from `dealPresentationHandRef`, never inside a memo that a ref write cannot re-run, and the live-turn browser case that sends an arrival window and then nothing stays in the suite (CLAUDE.md 10.6; production Post-Deploy E2E run 49950091614, cause #13456).
