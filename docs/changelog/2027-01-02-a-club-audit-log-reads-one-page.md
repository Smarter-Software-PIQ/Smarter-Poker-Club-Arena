# A Club's Audit Log Reads One Page (2027-01-02)

Opening the Audit Log on a club's admin page took production 570 ms and 42,128 blocks a time (4,366 calls measured in
`pg_stat_statements`), and the count beside it 620 ms.

**Why.** The newest 50 rows of one club had no index by club and time, so every row the club ever wrote was read and
sorted. The reading rule then asked `is_club_admin(club_id)` of each of those rows, which reads the membership, the agent
and the profile again: 14,332 times for the largest club.

**Now.** One index, `idx_audit_trail_club_recent`, and the same rule asked once per club the viewer is a member of. On a
copy with 24,000 rows for one club the owner's page went from 2,766 blocks and 34 ms to 55 blocks and under 1 ms. An
account that may not read the log is refused for 24,112 blocks instead of 93,398.

**What keeps it.** `tests/a-club-audit-log-reads-one-page.law.test.ts` counts the askings and pins the plan, and shows
that owner, admin, player, removed admin, another owner and a signed-out caller read exactly what they read before.
