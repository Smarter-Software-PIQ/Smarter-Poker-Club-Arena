# tests/a-club-owner-can-require-two-factor-for-staff.law.test.ts

A club owner sees "Staff With Two-Factor: N Of M" for their own club (counts only, never names, owner only) and can turn "Require Two-Factor For Staff" on only when every owner, co-owner and admin of the club holds a verified factor; the switch needs aal2 and is audited, and fn_ca_second_factor_required() honours the per-club rule beside the global staff_second_factor_policy rows (migration 20261211234043, native proof tests/sql/club-staff-second-factor-rule-2026-12-11/run.sh).
