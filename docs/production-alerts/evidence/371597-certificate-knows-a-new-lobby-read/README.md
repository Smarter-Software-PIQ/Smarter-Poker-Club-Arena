# Evidence: the certificate knows a new lobby read (alert row 371597)

**Production, Post-Deploy E2E 53123178513, job 164512759198 (January 1, 2027)**

- Build `f983d589b`: `Error: Financial read-only guard blocked 4 REST mutations: POST /rest/v1/rpc/fn_club_private_details` (four times).
- Recheck on the live build `f0076ecaa`: the same function, 2 blocked, "Reproduced on the release production now serves".

**Production catalog, read at about 12:08Z**

- `public.fn_club_private_details(uuid[])`: `provolatile = s`, language SQL, one `SELECT` from `clubs`.
- `smarter_private.caller_may_read_club_details(uuid)`: `provolatile = s`, one `SELECT EXISTS`.

**The new law on main's list (before)**

```
x has classified every database call the lobby and the app shell reach
+ "fn_club_private_details  (HomePage.tsx default > HomePage.tsx HomePage > HomePage.tsx HomePageInner > clubPrivateDetails.ts readClubsPrivateDetails)"
Tests  1 failed | 3 passed (4)
```

**With this change (after):** 4 files, 3,857 tests passed (the law, the guard, the unseen finish and the law registry). Client type check: no errors.

**Not run here:** the live certificate. It needs the production test account.
