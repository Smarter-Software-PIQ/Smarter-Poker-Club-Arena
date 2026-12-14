# server/src/engine/aHorsePreflopIsPricedNeverRolled.law.test.ts

`horsePreflopIsPricedNeverRolled` decides preflop by price, never by a draw: on the recorded people-present preflop nodes it gives one answer on every seed of the strategy stream with no draw reaching its refusing sentinel; the same public state opens to the same size whatever the hole cards (size never reveals the hand); the size picker plays the highest range EV and, within the engine's 0.12 bb indifference limit, the smallest tied size; and its measured fold shares are shares, non-decreasing in size within a seat.
