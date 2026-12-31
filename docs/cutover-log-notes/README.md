# Notes For The Engine Cutover Log

Each file here is one note for issue #11599 "Engine cutover log". A note is reviewed and merged like any other change, then posted once by `.github/workflows/engine-cutover-log-note.yml`:

```bash
gh workflow run engine-cutover-log-note.yml --ref main -f note=2026-12-30-owner-ordered-hand-restart
```

Add `-f dry_run=true` to see the comment in the run summary without posting it.

Rules, enforced by `scripts/ci/cutover-log-note.mjs`:

- The file name is a date and a short slug: `YYYY-MM-DD-what-happened.md`.
- Times are America/Chicago.
- No line may start with `Cycle:`, `Result:`, `Sealed SHA:` or `Serving SHA:`. Those are the lines the cycle readers parse, and a note is never a cycle result.
- No mentions and no em dashes. At most 6,000 characters.
- A note is posted once. A second dispatch of the same name posts nothing. To correct a posted note, add a new file that says what it corrects.

The scheduled cutovers, the owner-ordered restart route and the refusal alerts post their own comments. This folder is for what they cannot say: a custody decision, a hold, or something done by hand that the log must show.
