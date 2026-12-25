# server/src/tournament/theEntryCloseThatFreezesTheSeatsHoldsTheDeal.law.test.ts

Incident 8a3db051, 2026-12-10, satellite 24546108: the entry close (late
registration, rebuy or add-on close, or a funded guarantee) that freezes a
cohort satellite's seats holds the qualifier boundary synchronously, before
any pause can resume a table, and asks for the sweep: a field already inside
its seats is settled with no further hand, a field clear of its tickets is
released on the first read. Every write that marks the pool final in the
tournament manager goes through `markPrizePoolFinalized`.
