# Evidence: rollback-locks-out-dec24-accepters

Read-only, production, 2026-12-24.

| Time (UTC) | What                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| 14:12:02   | #14242 merges: the client on main sends `2026-12-23-18f2aacce0a36ac0` again                            |
| 14:17:16   | the last refusal in `client_error_events`                                                              |
| 14:17:24   | version `20261224141724`: the database accepts December 24 as current and December 23 as previous      |
| 14:24:30   | nine profiles now record `2026-12-24-8dec828dc0465029`; the rollback client is still queued to publish |

The installed `fn_ca_accept_terms_revision` raises `current_terms_revision_required`
when the revision sent is not the current one and the profile holds the current
one. `getTOSStatus` compared the two revisions for equality, so the rollback
client would ask those nine again and the database would refuse them.

Test: `tests/unit/ProfileService.test.ts`, "a later day on record", fails on the
file from `09811bcc7` and passes with this change.
