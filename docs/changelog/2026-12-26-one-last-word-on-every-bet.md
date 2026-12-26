# One last word on every bet

A phone solves cards, portraits and chips together; a wide table and a replay start each bet from the ring's geometry.
Each pass also ended with its own rule for what may be left on the felt. The defects behind ChrisMorgan21's report were
each in one of them and not the other, so the same mistake was found and fixed twice.

`settleTable` (`src/components/table/wagerSettlement.ts`) is now how all three end, and the only place that decides it:
a bet off a name, the board and other bets, reading as its own player's; a puck off its chips and the pot; then the
dealer button around them. The phone's `settleWagers`, the desktop's puck loop and its last fallback are gone. The first
guesses stay separate on purpose: they answer different questions.

`tests/the-dealer-button-never-hides-a-bet.law.test.ts` refuses a second one.
