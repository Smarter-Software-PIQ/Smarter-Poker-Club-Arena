# Graphify skips the bootstrap database dump

**2026-12-10.** `graphify update .` hung at 97% on every build: the SQL extractor
was parsing `supabase/bootstrap/pokeriq-20261203.sql`, a 36 MB schema dump, and
never returned (seen with py-spy in `extractors/sql.py`). `.graphifyignore`
already excluded `supabase/migrations/` for the same reason but not
`supabase/bootstrap/`.

Fix: one line, `supabase/bootstrap/`, in `.graphifyignore`. With it the
graph builds cleanly on a 2-core cloud container (60,007 nodes, 160,538 edges).
SQL stays out of the graph's scope per CLAUDE.md section 14, so nothing is lost.
