# The PL/pgSQL body check knows a statement trigger's transition tables (2027-01-01)

**What was wrong.** The rehearsal refused migration `20270101062111` with `42P01: relation "ca_alert_resolution_new" does not exist`, after installing it. A statement trigger gets that relation from its own `REFERENCING` clause, so the body is right and runs.

**Why it broke.** `scripts/ci/plpgsql-check-changed.sh` gave plpgsql_check the trigger's table but not the names of its transition tables. No migration since the check was written had changed such a function.

**The fix.** The names are read from the trigger and handed over. The check is stricter for it: a column a transition table does not have is now refused.

**What keeps it fixed.** `plpgsql-check-catches-a-body-that-cannot-run.yml` judges a body that reads them, one that reads a missing column and one that reads a name the trigger does not give.
