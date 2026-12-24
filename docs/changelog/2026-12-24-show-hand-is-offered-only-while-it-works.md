# Show Hand is offered only while it works (2026-12-24)

Players who tapped Show Hand were told "Your Hand Could Not Be Shown": seven
people on December 22 and seven on December 23. Over 14 days the engine answered
"No active hand" to 35 of 46 refused requests and "Can only show hand during
showdown", because the next hand had started, to 10.

The engine takes a whole-hand show only while the showdown is held. When the
hand is complete it lets the hand go. The button stayed until the next deal,
five to six seconds later, so a tap in that window could never work. It was also
offered to players whose cards were already face up, where it does nothing.

`src/lib/showHandOffer.ts` now decides. The button appears when the engine has
ruled the player's hand private, and leaves when that hand is complete.

Letting a player show a hand after it is complete would need an engine change
and is not part of this.

Pinned by `tests/unit/aRefusedTableDecisionSaysSo.test.ts`.
