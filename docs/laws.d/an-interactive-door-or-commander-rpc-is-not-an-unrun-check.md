# tests/an-interactive-door-or-commander-rpc-is-not-an-unrun-check.law.test.ts

`fn_ca_orphaned_checks()` excludes `commander_*` Club Commander product RPCs and `fn_caller_session_is_live`-gated interactive doors (after `commander_floor_sandbox_audit`, `fn_ca_integrity_review_queue`, and `fn_ca_integrity_escalate_pair` opened drift `5725b8a4` on 2026-12-12), registers explicit exemptions for all three, and scans `supabase/migrations/` at build time so no future migration can merge an unscheduled, unexempted check that will wake up `fn_ca_orphaned_checks_watch()`.
