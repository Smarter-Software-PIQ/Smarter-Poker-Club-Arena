# tests/failed-production-checks-reach-the-digest.law.test.ts
Every post-deploy-e2e.yml job records its conclusion for the exact revision it verified through the owner-only fn_ca_record_production_check_outcomes (one call, no retry), and fn_sp_digest_attention prepends the previous Chicago day's failed checks, read only from that ledger, as the first Needs Your Attention item.
