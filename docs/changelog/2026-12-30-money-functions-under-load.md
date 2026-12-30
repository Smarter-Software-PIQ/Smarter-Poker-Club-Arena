# The money functions keep every chip under load (2026-12-30)

`scripts/ci/test-money-load-on-production-schema.py` restores production's schema capture (no rows) into a
throwaway PostgreSQL 17 and moves synthetic money through production's own functions and triggers over many
connections. It never touches production.

## The long run

| What                          | Result                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Connections, time             | 38, 420 s of new requests, 498 s with the late repeats and the banking                                                    |
| People, tables, events        | 300, 40, 3                                                                                                                |
| Calls made                    | 63,059, of which 23,212 repeated an earlier request with its own key                                                      |
| Sessions killed while working | 2,095                                                                                                                     |
| Gave up on a lock, deadlocked | 2,080, 7                                                                                                                  |
| Applied                       | 5,965 buy-ins, 5,889 cash-outs, 3,780 hands, 5,705 agent sends, 2,582 claim backs, 2,465 event entries, 1,814 event exits |
| Journal rows written          | 37,816                                                                                                                    |
| Chips before and after        | 2,712,000.00 and 2,712,000.00                                                                                             |

Every check passed: each wallet equals its opening balance plus its journal, the tables and the event money
equal theirs, no balance is below zero, no request was applied twice, no refused request left a row, every
settled hand has one fee, one bank receipt and its whole drop, every journal checksum holds, and the nightly
ledger replay explains every account. With one cent slipped into one wallet the same proof fails.

## What was real

The capture was the one CI made that evening. Its function bodies match production in 13 of 16 groups exactly;
the other three each miss one function that needs a map or search extension this PostgreSQL does not have. The
triggers on the fifteen money tables match production exactly.

Not real: the people, clubs, tables and prices; the Supabase schemas (sign-in, live signals, schedules), which
are the cancel-chain harness's stand-ins; the cards, which are fixed; and the engine, whose stack arithmetic
`money-load/seed.sql` does. Agent sends start from one owner's wallet, which is the worst case for waiting.

## Not covered

Diamond games, Lightning, spins, satellites, rebuys, add-ons, insurance, jackpot payouts, tournament prizes and
the weekly rakeback run. A killed session was killed inside PostgreSQL; the server itself was not crashed.

A twenty-second version runs in `cancel-chain-production-schema.yml` whenever its files change.
