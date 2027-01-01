# frozen-creation-blames-a-change

Row 466769. Read on production at 2026-12-31T22:06Z, read only.

- One club operator, one club, client build `eb7a5bd5f`. Refused at 21:59:41, 22:01:05, 22:02:09 and 22:04:37Z (`client_error_events` 164744, 164758, 164761, 164764).
- Each refusal was followed by `PLAYER_ERROR_SHOWN`: "Could Not Create The Tournament Because Something It Depends On Changed. Refresh And Try Again." (164746, 164760, 164763, 164766).
- The tournament was created at 22:05:25Z, after the break. Only one was created.
- The live `fn_ca_normalize_new_mtt_capacity` raises `MTT_CREATION_PLATFORM_FROZEN` with ERRCODE 55000 when `fn_entry_purchases_frozen()` is true.

Law test on `e974e616a` (before the fix): 3 failed, 2 passed. With the fix: 5 passed. The 92 test files that touch these modules: 5,483 passed.
