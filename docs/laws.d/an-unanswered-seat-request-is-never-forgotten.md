# server/src/engine/anUnansweredSeatRequestIsNeverForgotten.law.test.ts

A cash-out or seat move whose reply was lost keeps its player out of the deal across an engine replacement, a "not now" answer (`platform_frozen`, `frozen`, `transient`) after a lost reply decides nothing, and a move that landed without its reply is asked for once more so the player is told where the chair went.
