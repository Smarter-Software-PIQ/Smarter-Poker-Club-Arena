# A Late Database Reply Is Asked For Again (2026-12-25)

## What Players Saw

Between 11:36 PM CST December 24 and 8:34 AM CST December 25, eight tournament hands started 2.0 to 12.3 seconds late, and table 7f90507b's hand 20.5 seconds late in all (the watch counted 9.8 of it). The waits were real.

## Why

The gateway in front of the database lost or delayed single replies while the database itself answered in milliseconds. The edge log shows requests from the engine, Vercel, Microsoft and Verizon alike held 2 to 19 seconds from 11:36:42 to 11:37:14 PM CST, with PostgREST answering the same requests in 2 to 20 ms, and again at 12:34:23 AM CST. The engine waited its full 15 second request deadline for a lost reply before asking again.

| Table                        | Time (CST)         | Late reply                                                    | Counted late      |
| ---------------------------- | ------------------ | ------------------------------------------------------------- | ----------------- |
| d3155771                     | Dec 24 11:36:55 PM | post-commit call, 9.3 s                                       | 6.7 s             |
| 9ba980f1, 45083458, 67ca858c | Dec 24 11:36:52 PM | one sweep read, lost: 15 s with the satellite's tables parked | 12.3, 10.2, 2.0 s |
| 7f90507b                     | Dec 24 11:36:57 PM | the same sweep read, then its own roster read, 10.8 s         | 9.8 s             |
| dab4b55e, 31fc5235           | Dec 25 12:34:23 AM | post-commit calls, 4.8 s                                      | 2.1 s each        |
| fe966415                     | Dec 25 8:34:21 AM  | post-commit call, no reply in 15 s                            | 9.6 s             |

## What Changed

- `server/src/services/supabase/lateReplyAskAgain.ts`: a request a table waits on that is safe to send twice (any read, the two post-commit doors, and three named sweep RPCs that settle nothing) is sent again at 1.0 s and 2.5 s while its reply is late. First success wins, the rest are dropped. At most eight copies at once.
- `poker_db_late_reply_total{outcome}` on /metrics.
- The hand-gap watch: a table a satellite parked at a bust recorded its wait under whatever label an earlier pause had left on it, so 10.6 s of 7f90507b's wait was forgiven as a scheduled break. The manager now says what the stop was when it lifts it: owed when the field was at its tickets, the engine's own wait when it was not.

## What Keeps It

`aLateReplyIsAskedForAgain.law.test.ts` and `aCloseoutHoldIsGradedByWhoLiftedIt.law.test.ts`.
