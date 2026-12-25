# Evidence: client-publishes-terms-production-refuses

Rows 463579, 463599 and 463601 are the December 24 occurrence. #14242 ends that
one; this change stops the next one.

## Production, read-only, 2026-12-24 14:06Z

`fn_ca_accept_terms_revision` called inside `BEGIN READ ONLY` for a user that
does not exist, with the service role claim:

| Revision                      | Sent by                     | Answer                                            |
| ----------------------------- | --------------------------- | ------------------------------------------------- |
| `2026-12-24-8dec828dc0465029` | the client on main and live | `22023 current_terms_revision_required` (refused) |
| `2026-12-23-18f2aacce0a36ac0` | the client before #14220    | `25006 cannot execute SELECT FOR NO KEY UPDATE`   |

The second answer is past the revision check, so it means accepted. Neither
call can write.

`client_error_events`, source `TOSAcceptanceModal.onAccept_error`: 173 rows from
10:00Z to 14:06Z. The last recorded acceptance on a profile is 10:09:22Z.
`operational_alert_events` held no row from the client publisher in 60 days.

## The gate against real PostgreSQL 16, with the functions from the migrations

```
no function       2026-12-24-8dec828dc0465029 unknown
dec23 installed   2026-12-23-18f2aacce0a36ac0 accepted
dec23 installed   2026-12-24-8dec828dc0465029 refused
dec24 installed   2026-12-23-18f2aacce0a36ac0 accepted
dec24 installed   2026-12-24-8dec828dc0465029 accepted
alert after refusal [
  { event_key: 'terms:2026-12-24-8dec828dc0465029', status: 'firing' }
]
alert after admit   [
  {
    event_key: 'terms:2026-12-24-8dec828dc0465029',
    status: 'resolved'
  }
]
nobody profile untouched {
  id: '00000000-0000-0000-0000-000000000000',
  club_arena_tos_accepted_at: null,
  club_arena_tos_revision: null
}
```

The alert table and recorder there were minimal stand-ins for the production ones.

## The law on the workflow from main

```
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/a-client-never-ships-terms-production-refuses.law.test.ts > the publisher cannot go around it > runs before the origin is touched, and nothing lets it pass on failure
AssertionError: expected -1 to be greater than 2
      Tests  1 failed | 15 passed (16)
```
