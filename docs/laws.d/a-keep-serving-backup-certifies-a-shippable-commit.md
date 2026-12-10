# tests/a-keep-serving-backup-certifies-a-shippable-commit.law.test.ts

A keep-serving or wakeup Backup (`backup-engine.yml`, workflow_dispatch with `after_cycle` or `wakeup_reason` and no `sha`) certifies the newest commit touching `server/`, `supabase/migrations` or a CONTROL_INPUTS path, the set that carries an exact Engine release prequalification, and plans nothing when that commit is the serving build; it never certifies a docs or test head the selector must defer.
