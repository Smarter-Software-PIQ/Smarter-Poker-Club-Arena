# tests/an-emergency-freeze-signal-reaches-a-player.law.test.ts

Opening or clearing an emergency money freeze sends one empty signal that signed-in players alone can read, and a failed signal never blocks the freeze (run on a real PostgreSQL).
