# 2026-12-10: Staff Second Factor Policy, And Append-Only Sensitive-Action Audit (lane W3-B)

Security swarm lane W3-B. Companion PRs: World Hub and Club Commander, branch
`claude/security-staff-mfa-audit-2026-12-10`.

## Inventory (read-only, production, 2026-12-10)

| Who | How many | Can do | Second factor before this |
| --- | --- | --- | --- |
| Platform god / admin (profiles.role) | 1 / 2 | Everything on /api/admin, /api/horses, platform-authority club and union writes | World Hub text-code proof on /api/admin; /horses only if enrolled; nothing on six Club Arena routes |
| Club owner / co-owner / admin (club_members) | 64 / 1 / 3 | Chip removal, club bank send and reverse, claim-back, roles, ownership, agent terms, rakeback terms, rake setup | None |
| Agents (super/agent/sub) | 54 / 30 / 6 | Cashier sends to their downline | None (not in scope) |
| Commander owner / manager | per venue | Staff add/change/remove, PIN resets, cage money | Admin PIN for /api/admin; none for staff changes |

Second factors enrolled: 0 World Hub text-code factors enabled; 1 Supabase TOTP
factor verified (a player account). Club Arena has no TOTP enrolment screen.

## What changed here

- `20261211030036_staff_second_factor_policy_and_gate.sql`:
  `public.staff_second_factor_policy` (service role only), `fn_caller_has_aal2()`
  (engine/service_role/no-context always true, the same shape as
  `fn_caller_session_is_live`), `fn_ca_require_second_factor()` (P0428
  SECOND_FACTOR_REQUIRED), `fn_ca_my_second_factor_status()` (the client prompt),
  and the guard as the first statement of nine doors: `fn_admin_remove_player_chips`,
  `fn_club_bank_send`, `fn_club_bank_reverse`, `fn_owner_wallet_claim_back`,
  `fn_club_set_member_role`, `promote_member`, `transfer_club_ownership`,
  `fn_admin_update_agent`, `fn_agent_set_player_rakeback`.
  `fn_complete_club_opening_setup` is left out: a leaderboard qualification
  candidate pins its exact body.
- `scripts/verification-harness/cashier-release-contract.sql`: once
  20261211030036 is recorded, the four cashier-pinned doors are hashed with
  exactly the inserted guard text removed, so their pins stay the same and still
  refuse any other change (proved on production read-only: inserting and then
  removing the text restores each live md5). Lane #13137's session guard, which
  rewrites the same four doors, will need the same treatment for its own line.
- `fn_ca_my_second_factor_status` reads `auth.mfa_factors` only when it is
  present (the rehearsal's schema-only copy does not carry it).
- `20261211030041_sensitive_action_audit_tables_are_append_only.sql`: ten audit
  tables refuse UPDATE/DELETE/TRUNCATE (P0403) except a foreign-key cascade or a
  named erasure by `fn_delete_user_gdpr`, `cleanup_reserved_certification_account`
  or `fn_sweep_test_account` (each logged to `ca_audit_erasure_log`); browser
  write grants revoked (`commander_home_audit_log` and `live_ban_audit` had them);
  the club settings trigger now records `bbj_enabled` (it watched only the
  retired `bbj_rake_enabled`).

## Decision: Club Arena rows are installed OFF

ON would refuse every club owner, co-owner and admin today: none can reach aal2
and there is no enrolment screen. The guard is in place and one UPDATE of a row
turns it on. Before turning `ca_club_*` ON, Club Arena needs a TOTP enrolment
screen (`supabase.auth.mfa.enroll/challenge/verify`) that reads
`fn_ca_my_second_factor_status()` (`prompt_enrollment`), built to #SmarterDesign
and approved by Dan. `ca_platform_admin` is OFF for the same reason: the World
Hub factor is a text code, which never sets aal2. `wh_platform_admin` is ON and
governs the World Hub routes.

## Coordination

Independent of `claude/security-sessions-2026-12-10` (PR #13137): both installers
insert one statement after the top-level BEGIN of a door, skip a door that already
carries their own guard, and leave the other's line alone, in either order. Based
on main.

## Proof

- `tests/sql/staff-second-factor-2026-12-10/run.sh` (PostgreSQL 16): before, an
  aal1 owner reaches every door and audit rows can be rewritten; after, with the
  owner row ON, an aal1 owner is refused at every door with nothing written, an
  aal2 owner, a non-staff caller, the engine and a no-context caller pass; audit
  rows refuse UPDATE/DELETE/TRUNCATE, a GDPR erasure works and is logged, a
  SET NULL cascade still works, `bbj_enabled` is audited. Second installs are
  no-ops. PASS.
- Every door and eraser on production was checked read-only to be placeable.
- Laws: `tests/staff-actions-ask-for-the-second-factor.law.test.ts`,
  `tests/sensitive-action-audit-is-append-only.law.test.ts`.

## Needs installing

Both migrations, through the normal merged-migration route.
