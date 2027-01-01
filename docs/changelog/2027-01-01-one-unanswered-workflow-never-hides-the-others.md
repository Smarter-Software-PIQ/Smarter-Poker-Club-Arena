# 2027-01-01: one unanswered workflow never hides the others

**Seen.** From 05:19Z the hourly Production Integrity Audit said "could not tell" about main (alert 467002), with every other workflow readable.

**Cause.** The reader stopped at the first workflow with runs on main but no verdict. "Migration merge window (merge group)" only ever skips on main until a merge queue exists, so this would have repeated every hour, and a red workflow would not have been named.

**Fix.** A workflow that has only ever skipped is listed by name as not applicable. Any other workflow without a verdict still makes the audit "could not tell", never green, but red workflows are reported first.

**Checked.** Run read-only against live GitHub at about 05:23Z, the fixed reader read 282 workflows and passed. It named two fresh failures the audit could not show: "Applied Migrations Are Recorded" and "Window Migrations Install Before Merge".
