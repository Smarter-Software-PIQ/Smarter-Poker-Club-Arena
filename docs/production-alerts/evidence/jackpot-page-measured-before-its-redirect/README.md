# Post-Deploy E2E 52982714675, shard 4 of 4 (2026-12-31)

One of 206 browser checks failed, and failed again on the second look: the jackpot page "navigated while resizing to tablet".

- **Failing run:** the check recorded `/clubs/crest-cert-template-2c56f151-88339/jackpot` as the final address, then found `/clubs/crest-cert-template-2c56f151-88339?bbj=1`.
- **Passing run 52968638669, two hours earlier:** it recorded `/clubs/crest-cert-template-525a6155-71372?bbj=1` from the start.

The product is right. Since December 23 the old jackpot page opens the club lobby with the jackpot window (`ClubJackpotModalRedirect` in `src/App.tsx`). That redirect waits for the membership read. The check waited only for the club's id to become its name.

## Test

Before the fix:

```
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  |page| tests/unit/postDeployVerificationSettles.test.ts > waits for the final member destination of clubs/uuid/jackpot at /clubs/slug/jackpot
      Tests  1 failed | 37 passed (38)
```

After it, the file passes. The browser check itself was not run here: it needs the certification account.
