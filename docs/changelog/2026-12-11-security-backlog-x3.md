# 2026-12-11 Security backlog, lane X3 (database half)

Migration `20261211141644_private_bankroll_files_messenger_types_cashier_second_factor.sql`
(ordinary install, no hot-table lock; functions, one bucket row, storage
policies, a CHECK on the 8-row policy table). Companions: World Hub #3913 and
Commander #345 (same branch name). World Hub #3913 must merge only after this
is installed.

1. `bankroll-private` bucket (private, 25 MB, photos and PDF) with four
   owner-only storage rules (`<uid>/...`). World Hub uploads bankroll files
   there and signs every read. Old files in public `user-media/<uid>/bankroll/`
   (6 objects) are not moved.
2. `messenger_media` takes the phone video/photo types the main Messenger
   composer accepts (QuickTime, M4V, 3GP, AVI, HEVC, MKV, HEIC/HEIF); stays private.
3. `staff_second_factor_policy` gains `commander_cashier` (cashier, dual-rate
   cage staff), installed OFF, for Commander's cage money gate.
4. `fn_ca_set_club_bbj_enabled_as` and `fn_union_issue_weekly_invoices_as`
   (service_role only): the change and its `audit_trail` row naming the
   verified actor, one transaction. The service role left `auth.uid()` NULL,
   so the BBJ toggle wrote no audit row at all and invoice issue had no actor.

Proof: `tests/sql/security-backlog-2026-12-11/run.sh` (PG16; 10 browser-role
cases before/after/again, plus verify.sql). Law:
`tests/security-backlog-2026-12-11.law.test.ts`.
