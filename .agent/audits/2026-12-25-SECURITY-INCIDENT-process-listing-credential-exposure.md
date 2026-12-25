# 2026-12-25 SECURITY INCIDENT: a process listing printed another process's environment into an agent transcript

**Status: OPEN. Rotation is the account holder's decision.**

No secret appears in this record.

- **What happened.** On the morning of December 25 (Chicago) a worker agent of the promo chip chat listed running npm processes with `pgrep` on the owner's Mac. The output carried their environment: a Hetzner API token and a Supabase database password. CLAUDE.md section 1.2.5 (2026-11-10) forbids that command; the worker's brief said "no secrets in output" but did not repeat the rule.
- **Where the values went.** The worker's own session transcript only. The worker did not use or repeat them, and its report named the kinds without the values. The coordinating session never saw them.
- **What it needs.** Rotate both. Rotating the database password touches every service that connects with it, so it wants a planned moment, not a side effect of this work.
- **What changes.** Print only a pid and an executable name (`pgrep -x`, `ps -axo pid=,comm=`), and put that line in every helper's brief.
