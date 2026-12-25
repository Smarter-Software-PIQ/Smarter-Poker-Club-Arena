# A Dropped Name Leaves The Schema Contract (2026-12-25)

The Schema Integrity Audit was red on every run from at least December 22. The contract named 20 functions and 2 columns production no longer has: 16 from the `plpgsql_check` extension, which left the public schema, four retired functions (`is_vip`, `fn_purchase_vip_card`, `auto_calculate_session_comps`, `update_promotion_totals`), and `feature_pricing.vip_tiers_included` and `diamond_reward_budgets.spent_diamonds`.

They are removed. Each was read as absent on production first, and nothing in `src`, `server/src` or a live database function calls one. A new law fails the pull request that drops a name without removing it.
