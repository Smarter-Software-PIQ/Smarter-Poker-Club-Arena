# tests/an-events-change-lane-call-waits-in-the-engine.law.test.ts

Every database function the engine calls that takes an event's change lane in Postgres is in the engine's serialized lane set, so lane calls queue in the engine and never pile up holding pool connections in the database.
