# The post-deploy cashier contract follows the set-based policies

**What failed.** Since migration `20261215063240_set_based_agent_member_boundary_rls` installed in the December 16
04:00 window, `Certify the live cashier database contract` in `post-deploy-e2e.yml` failed on every production run
with `club_members cashier_downline_read policy drift` (last seen on run 49950091614, client `fbf4a9ef`).

**Cause.** `scripts/verification-harness/cashier-release-contract.sql` required both `cashier_downline_read` and
`agents_cashier_scoped_read` to call `fn_club_viewer_can_transact(` per row. The migration deliberately replaced those
probes with `fn_viewer_downline_member_keys()` and `fn_viewer_all_scope_club_ids()`. Production was correct; the
contract was one migration behind and its red verdict hid every check after it.

**Fix.** When `20261215063240` is recorded, the contract requires the set-based form in both policies, refuses the
per-row probe, and checks the two helpers are zero-argument, STABLE, SECURITY DEFINER with a pinned search path, closed
to `anon` and open to `authenticated` (read from production December 16, 23:20 Chicago). A database without the
migration keeps the original check.

**Pinned by** `tests/agent-member-boundary-rls-stays-set-based.law.test.ts`. Verification only: no schema, policy,
grant or product change.
