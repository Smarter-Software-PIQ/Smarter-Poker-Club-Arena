# 2026-12-22: the deal never eats the first clock, and the deal's fixes are proven in a browser

Follow-up to #13951 (the hero's cards wait for the deal; dealt cards are ghostly).

## Shipped

- **Engine.** On regular tables the first turn opens 400 ms into the hand, while the cards are still flying (Dan 2026-09-07: no dead air at the top of a hand). Since the client now hides the cards and controls until the deal ends, the first player lost up to about a second of clock. That turn now carries the unshown part of the deal on top of its clock (`unshownDealMs`). Hands are not slower, later turns are unchanged, and horses and humans get the same.
- **Deal camera.** The lens is one function, `dealCamera`.

## Why each one broke, and what stops it now

| What broke                           | Why                                                                                                        | What stops it                                                                                                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hero's cards showed mid-deal         | The hold was built for Lightning only, and regular tables also ended it early when the hero's turn arrived | `tests/live-turn/tournament-rebuy-hero-cards.pw.ts` records every painted frame of a regular table's deal in three frame orders, with the hero first to act. All three fail on the build before #13951 |
| Dealt cards were bright              | The 3D renderer hides the CSS cards and had no opacity of its own                                          | The same browser test reads the opacity of whichever renderer is flying                                                                                                                                |
| Landed cards became blank rectangles | Near plane of 1 left too little depth precision to separate a card's back from its body                    | `tests/unit/dealCamera.test.ts` measures the depth steps between them                                                                                                                                  |
| Cards flew past the seats            | Camera distance divided by the flight's duration instead of 360                                            | The same test projects seats through the camera at four felt sizes                                                                                                                                     |
| First player lost clock to the deal  | The engine's turn did not know the deal was still being shown                                              | `SeatFirstActualDeal.test.ts` launches real hands and checks the clock; `theDealNeverEatsTheFirstClock.test.ts`                                                                                        |
