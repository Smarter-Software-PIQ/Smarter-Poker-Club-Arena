# server/src/engine/aRefusedPreparedHandIsReleased.law.test.ts

When the database refuses to begin or save a prepared hand, nothing was saved and no card was dealt, so
the engine releases the hand and the table is between hands again: a table break can claim it, or it deals
the next hand. On 2026-12-24 a table kept such a hand and dealt nothing for ten minutes (alert 463456).
A save nobody answered is still unconfirmed and still fences the table, and a refused hand the engine
cannot release fences the table at once instead of waiting for the pause reaper.
