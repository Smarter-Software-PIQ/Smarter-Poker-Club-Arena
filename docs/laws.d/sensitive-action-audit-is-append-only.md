# tests/sensitive-action-audit-is-append-only.law.test.ts

The ten sensitive-action audit tables (audit_trail, admin_audit_log, role_changes, club_arena_audit_logs, commander_audit_logs, commander_activity_log, commander_home_audit_log, live_ban_audit, rake_rate_audit, commission_rate_audit) refuse UPDATE, DELETE and TRUNCATE except a foreign-key cascade or a named, logged erasure by one of three functions; no browser role holds a write grant on them; the club settings trigger records bbj_enabled.
