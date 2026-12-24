# Late registration takes the seat, and a player who cannot enter is heard

2026-12-24

- The Sign Up card's artwork is fetched when an event is opened or Register is pressed, and is in the card's first frame. The catalogue stays out of the initial bundle.
- A Sign Up card open with Confirm out of view, or closed and reopened within 15 seconds, is reported to the first-party error sink. The alert that counts those reports ships separately.
- The cross club tournament page offers Register again. It compared the status in lower case; the database writes capitals, so every upcoming event showed a dead plate.
- A re-entry from the tournament lobby goes to the new seat, and a late registration from the in-game lobby no longer leaves the lobby covering it. A closed in-game lobby stops reading.
- A fifth game is refused in plain words, once, instead of "Could Not Confirm".
- The add-on is offered only to an entry the server would sell it to, and rebuy eligibility is asked again when the level moves.
- A lobby card closes late registration on whichever of its two deadlines passes first, and does not flash Watch when its event starts.
- A free satellite is named Free Buy, not 0 Chips.
