# tests/live-wallet-connection-recovery-and-hardening.law.test.tsx

Live wallet and member realtime subscriptions self-recover via bounded jittered
exponential backoff after `CHANNEL_ERROR`, `TIMED_OUT`, and `CLOSED` without
waiting on a 30-second health tick, detect retired channels stuck in `leaving`
state, keep `PostgresSyncHooks` (`global_db_sync`) alive across `CLOSED` and
more than five consecutive failures, avoid false-positive critical error toasts
on background invalidation channels or hidden/offline socket suspensions,
normalize all private `club-roster-wallet:`, `member-record:`, and
`club-roster:` topics to lowercase UUIDs, and block non-UUID club slugs from
reaching UUID realtime filters or lobby RPCs.
