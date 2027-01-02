# tests/the-lightning-wait-default-has-one-owner.law.test.ts

`fn_lightning_config` asks `fn_lightning_latency_wait_min_pool` for the default `alert_latency_wait_min_pool` instead of holding its own copy. The two copies disagreed (18 against 24), so the December 29 raise never took effect and NLH .25/.50 Lightning raised false wait alerts (466700, 466701). The test runs the real functions on a scratch PostgreSQL: a game with no number of its own gets the rule's answer, and a game's own number, 0 included, still wins.
