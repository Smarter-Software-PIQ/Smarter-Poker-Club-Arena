# tests/ops-watch-isolation-low-chips-and-lag-telemetry.law.test.ts

Guards `20261230193000_harden_watch_isolation_low_chips_lag_snapshot_and_health.sql`: per-watch 5s `statement_timeout` isolation and `smarter_private.dispatcher_step_telemetry` telemetry/alerting inside `sp_ca_minute_watch_dispatcher`, sanitized `pg_stat_activity` blocker snapshots in `fn_ca_post_commit_lag_watch`, and the global `to_regprocedure` + heartbeat health check RPC `fn_ca_minute_watch_health_summary`.
