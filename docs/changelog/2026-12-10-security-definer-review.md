# 2026-12-10: complete SECURITY DEFINER review (security swarm lane W1-A)

The advisor lane earlier tonight sampled the owner-rights functions the Data API
exposes. This lane reviewed all of them.

- **Scope.** 1,175 SECURITY DEFINER functions in `public` executable by
  `authenticated`, 34 of them also by `anon` (`smarter_private` is outside
  `db-schemas`). Read from production's catalog with SELECT-only queries.
- **Mechanical pass.** Each body classified: caller check (a, 1,075, including
  through helpers), uncompared user-style argument (b, 93), unguarded money /
  seat / role write (c, 1), unguarded sensitive read (d, 2), no browser caller
  (e, 406). Callers came from a scan of every tracked source file of the three
  repositories, plus the names clients build at runtime.
- **Manual pass.** Every function without a caller check (100) and every b, c
  and d was read. None acts on an arbitrary user; no body needed a new check.
  `fn_bbj_hand_detail` / `fn_bbj_recent_hits` return only showdown holdings
  (verified on the newest BBJ hands) on a deliberately public board.
- **Change.** `20261211013933` revokes EXECUTE from PUBLIC, anon and
  authenticated on the 210 functions with no browser reader of any kind (no
  source reference, no policy / invoker function / view / default / CHECK
  reader, not a trigger, not created after 2026-11-20). service_role keeps what
  it had. Ten of the 210 had no caller check (for example
  `fn_ca_club_user_reporting_scope`, any user's role in any club).
- **Proof.** `tests/sql/security-definer-review-2026-12-10/run.sh` (PostgreSQL
  16): fixtures open before, closed after, service_role kept, unlisted definer
  untouched, second install a no-op, ~30 ms.
- **Pinned.** `tests/browser-roles-lose-unreferenced-security-definers.law.test.ts`.
- **Inventory.** `docs/audits/2026-12-10-security-definer-inventory.md`.
- **Open.** `fn_home_is_group_staff` lets anon ask whether a named user is staff
  of a home group (RLS uses it, so not revocable here); World Hub routes that
  fall back to the anon key keep their functions' grants.
