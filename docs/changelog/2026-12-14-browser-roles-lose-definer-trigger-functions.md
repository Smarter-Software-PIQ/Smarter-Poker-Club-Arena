# 2026-12-14: the browser roles lose the 20 owner-rights trigger functions

## What the advisor showed

Supabase's security advisor on production, read on 2026-12-14 (read-only):

| level | lint                                               | count | state after this change                                                       |
| ----- | -------------------------------------------------- | ----- | ----------------------------------------------------------------------------- |
| ERROR | security_definer_view                              | 2     | kept on purpose (below)                                                       |
| WARN  | function_search_path_mutable                       | 12    | kept on purpose (below)                                                       |
| WARN  | extension_in_public                                | 2     | kept on purpose (below)                                                       |
| WARN  | anon_security_definer_function_executable          | 33    | kept: curated public endpoints in docs/security/anon-executable-definers.json |
| WARN  | authenticated_security_definer_function_executable | 983   | 963 after this change                                                         |
| INFO  | rls_enabled_no_policy                              | 1,308 | kept: deny-all by design                                                      |

No auth-configuration lint was raised.

## What changed

`20261214214228_browser_roles_lose_definer_trigger_functions.sql` revokes
EXECUTE from PUBLIC, anon and authenticated on the twenty SECURITY DEFINER
functions in public that return `trigger` and were still granted to
`authenticated` by name. The 2026-12-10 review kept them as hygiene only.
PostgreSQL never lets a browser call a trigger function directly, and a
trigger fires without checking EXECUTE on its function, so closing them
removes twenty warnings and changes no behaviour.

- Native proof: `tests/sql/browser-roles-lose-definer-triggers/run.sh` (a
  signed-in insert still fires the closed AFTER trigger, which writes a table
  the caller cannot write; a closed BEFORE trigger still refuses).
- Law: `tests/browser-roles-cannot-execute-definer-trigger-functions.law.test.ts`.
  It also requires every later migration that creates an owner-rights trigger
  function in public to close it in the same file, because Supabase's default
  privileges grant every new function to anon and authenticated.

## Checked and left as they are

- **The 16 definers added since the 2026-12-10 inventory** (second factor,
  integrity queue, emergency money freeze, cashier tickets, notification
  health): each checks its caller, directly or through a helper
  (`fn_ca_caller_owns_club`, `fn_ca_can_review_club_integrity_queue`,
  `fn_ca_second_factor_required`). No change needed.
- **The other 963 authenticated definers** are the browser RPC surface; each
  was classified with a written reason in
  `docs/audits/2026-12-10-security-definer-inventory.md`. The advisor warns on
  every definer a browser may call, wanted or not.
- **`tournament_players_public` and `hand_history_for_viewer`** run as their
  owner on purpose: they mask closed persons' names and anonymous hands that
  the base tables' policies hide. `security_invoker` would drop or leak those
  rows. Pinned by `tests/a-closed-persons-tournament-name-is-not-public.law.test.ts`
  and `tests/anonymous-seats-sessions-and-stats-stay-closed.law.test.ts`.
- **The 12 unpinned search paths** are the deliberate exemptions of
  `2026-11-27-invoker-functions-pin-their-search-path.md`: procedures that
  COMMIT, sealed functions, and SQL helpers that must stay inlinable.
- **pg_trgm and vector in public**: moving vector breaks 106 dependents
  (`2026-12-10-security-advisor-triage-plpgsql-check-and-rollup-markers.md`).
- **`fn_home_is_group_staff`** (open in the 2026-12-10 inventory) is no longer
  executable by anon.
