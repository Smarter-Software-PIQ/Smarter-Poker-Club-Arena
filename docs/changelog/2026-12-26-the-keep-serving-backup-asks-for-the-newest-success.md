# 2026-12-26 - the keep-serving Backup asks GitHub for the newest passing prequalification

The 2026-12-25 04:00 Chicago cycle kept serving. The Automatic Backup daily
reservation's Backup run (51770172847) skipped its refresh with "DEFERRED: no
passing Engine release prequalification run on main" although dce85aa48350 had
passed at 05:36Z. backup-engine.yml read the ten newest prequalification runs and
searched them for a success; a merge window had just started ten runs, all still
running, so the page held no success and the answer was NONE.

Why it broke: a page of runs is a sample of the newest runs, not an answer to
"which is the newest that passed". Any window merging ten or more pull requests
repeated it. Reported by pa25 lane A in COORDINATION-INBOX.md (2026-12-25T17:32Z).

Fix: the query asks GitHub (`status=success&per_page=1`); an empty list is NONE,
an unreadable answer stays empty as before.

Hardening:

- the law's fake GitHub now applies GitHub's own status filter and page size, and
  a case puts twelve running runs ahead of an older success (fails on the old
  line, passes on the new one);
- tests/a-release-workflow-asks-github-for-the-newest-success.law.test.ts refuses
  any release workflow line that searches a page of runs for a success.
