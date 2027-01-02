# A direct install names its saved file (2026-12-28)

**What was wrong.** On December 27 twelve database changes reached production with no file on any main. Six
were named as probes. Nothing noticed until the hourly audit ran, which GitHub started five times that day
(issue #14742).

**Why it broke.** World Hub and Club Commander install through the Supabase migration endpoint before their
file merges. That is their documented route, about twenty installs a day, so the manual-DDL guard admits it.
Nothing at that moment asked for the file. The rule to save it lived in documents, and the audit speaks after
the session that made the change has gone.

**What changed.** Migration `20261228145929`: an install through that endpoint starts with

    -- @file: world-hub <40-character commit> supabase/migrations/<file>.sql

(or `commander`). Before the first schema command takes a lock, the database reads that file from GitHub at
that commit and requires its text in what was sent. No line, no such file, or other text: refused, with the
steps to take. Pushed is enough; merged is not asked, so the order those repositories work in stays.

- GitHub cannot be read: the install goes ahead with a warning. An outage there never stops an install.
- Our own outage: the recorded override of rule 8, `SET LOCAL ca.break_window_migration_override = '<why>';`.
- The protected applier, the window installer, pg_cron, the engine and Supabase's roles are never asked.

**Not covered.** A migration that only changes rows runs no schema command, so the database cannot stop it
here. A pushed file whose branch never merges still has no file on main. The hourly audit finds both, and World
Hub #5051 makes that audit start on time.

**Checked on production, January 1, read only.** The World Hub rule has been in force since December 28. Of 36
direct installs since December 31, 24 named a World Hub file; the database read all 24 from GitHub and each was the
same text. Ten named none and two named a Club Arena file: those twelve would now be refused, with the steps.

**Proof.** `scripts/ci/test-manual-ddl-is-refused-postgres.py` section 8, on PostgreSQL 16 and 17, with a
stand-in for the one function that reads GitHub. Before this migration the unnamed install in section 3 of the
same file goes in; after it the same shape is refused.
