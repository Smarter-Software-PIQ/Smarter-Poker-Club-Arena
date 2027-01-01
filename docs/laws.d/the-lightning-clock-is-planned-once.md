# tests/the-lightning-clock-is-planned-once.law.test.ts

The Lightning clock and the questions built on it stay `LANGUAGE plpgsql`, so Postgres plans them once a session, not on every nested call. The Horse fleet reading asks the shared fee plan only about fees that are not captured.
