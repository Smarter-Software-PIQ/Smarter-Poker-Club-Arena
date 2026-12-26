# A release change is read where it is answered, and one function has one merge at a time

2026-12-25. From the owner's morning summary: 60 failed production checks on
December 24, and 10 `MergedMigrationNotInstalled` alerts.

## What the 60 failures were

About 30, from 04:18 to 08:17 Chicago, were the published Terms and the
database's Terms disagreeing (HTTP 409). #14242 and #14246 fixed that.

These could still happen, and each is fixed here:

| run         | what went red                                                  | cause                                                                                                                                        |
| ----------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 51732705904 | Club Data certificate                                          | the step runs under `bash -e`; the re-check's exit 3 ("only the release changed") ended the step before the next line could accept it        |
| 51708258729 | Client browser verification, with every listed suite at exit 0 | the lobby suite was a non-verdict, but its coverage contract read the first attempt and failed the run; its exit code was not in the summary |
| 51770159264 | Sweep shard 2                                                  | the club page changed route 29 ms before it was read; the setup gave up and the shard ran nothing                                            |
| 51745178803 | Live-table, SNG                                                | the watched match ended, its replacement was admitted 5 s before the 90 s ran out and dealt 17 s later                                       |

Not fixed here: run 51721669224 showed "Reconnecting To The Table" on a Spin.
The engine dealt throughout; that browser had fallen 3.3 s behind and was brought
to the present. The check is right to refuse it.

## Why one function needs one merge at a time

On December 24 the merge window opened #14212 and #14199 two seconds apart. Both
replaced `fn_ca_money_tripwire`. The window compared each with main and never
with the other, so both merged, production refused the second, and seven newer
migrations waited behind it.

Pull requests that define a common function now take four-minute turns read from
the clock, with a closed minute between turns. Nobody chooses who is first, and
one that cannot merge gives way.

## The summary called a cleared alert a verified fix

A resolved financial alert still answered "verified fixed"; the December 9
ruling reached the other three sources and missed this one. Migration
20261225162037 makes it answer "recovered, cause not yet verified fixed".

## Hardening

- `tests/a-cleared-financial-alert-is-not-a-verified-fix.law.test.ts`

- `tests/a-workflow-step-reads-the-exit-code-it-asks-for.law.test.ts` reads every
  workflow step, not only the one that broke.
- `tests/two-pull-requests-that-replace-one-function-merge-in-turns.law.test.ts`
  replays the December 24 pair through the real publisher.
- `tests/unit/preNavigationBoard.test.ts`: only a proven ending buys the
  replacement its own time. A table that stops dealing still fails.
