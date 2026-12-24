# server/src/tournament/TheSpinButtonIsDrawnBeforeTheFirstDeal.law.test.ts

The two beats after a Spin wheel (chips shown, first button drawn) are measured back from the instant the engine may deal, so the draw always lands before the first hand; the engine refuses a first-button draw once a hand has been dealt and the dealing loop never lets a stored draw beat a rotation that already has a button, so hand two always moves the big blind one seat (recorded pairs b63601a8 -> 234a9da7 and ff09bee1 -> fa23cb74, 2026-12-22).
