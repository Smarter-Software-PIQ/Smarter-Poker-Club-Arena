# 2026-12-27 — the saved-task queue drains the live list

Club Arena PR #14586 asked for two save-queue repairs: a Save pressed while an earlier send was in flight must not be dropped, and a permanent 400/409 must not deadlock later saves. #14586 closed unmerged because it conflicted with later main. #14648 re-landed the menu re-drain and the 400/409 drop, and that work is live.

Two holes stayed open after that landing.

**The drain still snapshotted the queue.** `sendPendingSaves` read `readPendingSaves` once and walked that frozen list. A Save pressed while `keep-1` was in flight stayed queued until `MicroTasksMenu` ran a second drain. If that second drain never ran, the press sat until the next feed read. The source fix is to read the live queue after every answer, removals first, and to remember each offer/choice pair so a permanent refusal cannot loop.

**A refused answer threw away the server list.** World Hub answers a full saved list with 409 and `{ saved: [...] }`. `postOfferwall` kept that payload only on success, so the client could not put the account list back. Failed answers now keep the payload. A 400/409 with a `saved` array writes that list; otherwise a refused save is removed locally and a refused unsave is put back.

The pass-2 aria-label law also scanned `MicroTasksMenu`, where the streak pill used to live. The pill now lives on `MicroTasksSection`, so the law scans that file too.

Tests: `tests/unit/earnDiamondsFeed.test.ts` (mid-flight save is sent in the same drain), `tests/micro-tasks-tell-the-truth.law.test.ts` (live-queue drain pin and section span scan).
