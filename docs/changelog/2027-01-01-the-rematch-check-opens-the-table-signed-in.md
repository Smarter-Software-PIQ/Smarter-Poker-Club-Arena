# The rematch check opens the table already signed in (alert 467116)

**What happened.** The live loss card certificate failed twice in a row in WebKit as an iPhone: run 53104548567
(07:12Z) and run 53115277494 (08:56Z). Both stopped with `page.goto: WebKit encountered an internal error` while
opening the table, before any check of the loss card. Chromium passed all 23 cases in both runs.

**What is established.**

- The last WebKit pass was run 53079662770 (03:11Z). The runner image, all 231 installed system packages and the
  WebKit build (v2248) are the same in the pass and in both failures.
- Both failures are at the same step. The script opened the lobby signed out, wrote the sign-in into it, and left
  for the table at once, while the lobby was still loading and registering its service worker.
- Real iPhone players were using tables after the first failure: their non-automated reports from table pages run to
  08:14Z. This is not an outage for players.

**What is inferred, not proved.** That leaving the half-started lobby is what WebKit refused. WebKit cannot be
installed where this was investigated, so the failure was not reproduced.

**The change.** The player's browser is created already signed in, and the table is the first page it opens. That is
how `river-peel-case.mjs` and `standalone-club-pages.mjs` already do it. Nothing is retried and no limit changed: if
the table itself is what fails in WebKit, the certificate still fails, and it now also logs a page that crashed.

**Kept from coming back.** `tests/unit/certifyHeadsUpRematch.test.ts` opens the table through the real function and
fails if another page is opened first. Two failed certificates in a row still reach the alert store.
