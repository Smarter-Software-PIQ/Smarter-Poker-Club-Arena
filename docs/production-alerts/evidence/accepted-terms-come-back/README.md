# accepted-terms-come-back (alert 371597, Post-Deploy E2E)

Read 2026-12-24, 20:05Z to 20:25Z.

**The failure.** Step "Verify agent bank and private-data boundaries with the
isolated identity" failed in 29 of the 30 completed full runs from
2026-12-23T07:38Z to 2026-12-24T17:24Z. The privacy half passed in every log
read. The assignment half stopped with
`locator.waitFor: Timeout 60000ms exceeded ... [data-profile-gate-status]:not([data-profile-gate-status="pending"])`
in 6 of the 7 failing logs read; run 51321917495 stopped in the Terms check
itself, which #14176 has since repaired. The other failing runs were not opened
one by one. Run 51561183494 passed, so it is a race.

**What the browser did** in run 51634004311 (Supabase edge log, HeadlessChrome):

| Time (UTC)           | Request                                                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 18:08:51.531         | last `get_my_full_profile` before acceptance (fills the 2 s cache)                                                         |
| 18:08:52.419         | terms accepted (the receipt in the job log)                                                                                |
| 18:08:52.525         | `clubs?select=slug,union_id,is_union`: `SlugEnforcer`, about to change the address                                         |
| 18:08:52.722         | `fn_ca_pending_player_notice` and `sp_daily_rewards_v1`: sent only after the profile gate has answered, so the page was up |
| 18:08:54 to 18:09:55 | only background polling; the layout, and its gate marker, had gone                                                         |

**Inferred, not seen:** the screenshot and page of that run could not be opened
from this session, so the Terms screen there is inferred from the timing above
and from the test, which brings it back on the old code in the same order.

**Test.** `tests/unit/acceptedTermsStayAccepted.test.tsx` runs the real
`ProfileService` and `ownProfile` cache. Old code: 3 of 3 fail. New code: 3 of 3
pass. With only the cache clearing, the late-read case still fails.

**Detection.** Post-Deploy E2E exercises this exact path after a publish and
already writes to `operational_alert_events` with `target_task_id`.
