# tests/a-finish-writes-only-the-prizes-that-change.pg.law.test.ts

Guards the prize stamp of `fn_settle_tournament_places`: a finishing tournament writes a player's prize only when it is not already the settled one, so it does not hold other players' rows while it rewrites the whole field.
