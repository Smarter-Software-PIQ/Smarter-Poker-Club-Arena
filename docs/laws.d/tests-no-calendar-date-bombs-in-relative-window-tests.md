# tests/no-calendar-date-bombs-in-relative-window-tests.law.test.ts

Forbids seeding hardcoded calendar dates into `ca_hand_facts` or `hand_history` inside any `tests/unit/*.pg.test.ts` file that calls a relative `p_days` (`now() - make_interval(days => p_days)`) player-stats RPC, preventing 30-day calendar time-bombs from halting client publication.
