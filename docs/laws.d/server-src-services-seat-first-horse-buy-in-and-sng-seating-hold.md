# server/src/services/seatFirstHorseBuyInAndSngSeatingHold.law.test.ts

Owner order December 28, 2026: when a horse joins a seat-first table (Heads-Up Sit & Go or Spin) where a human is waiting, the server announces `seat_first_buying_in` and pauses 4–9 seconds before committing the seat RPC, `TournamentManagerBase` holds the first deal of a non-Spin seat-first Sit & Go for 3.5 seconds so the full seated table is visible before cards are dealt, and `TablePage.tsx` renders the Buying In state and continues painting `table_seats` until the first engine snapshot arrives.
