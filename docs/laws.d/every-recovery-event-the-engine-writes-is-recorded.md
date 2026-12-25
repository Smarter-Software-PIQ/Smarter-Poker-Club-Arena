# tests/every-recovery-event-the-engine-writes-is-recorded.law.test.ts

Every event name the engine writes to `engine_recovery_events` is in the latest `engine_recovery_events_event_check`; a name that is missing is refused by the table and the evidence of that recovery is lost without an alarm (one name in October 2026, three in December).
