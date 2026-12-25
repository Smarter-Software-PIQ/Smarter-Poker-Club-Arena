# Player protection: new-device sign-in notice and Sign Out Everywhere (2026-12-11)

Lane: account-security. Owner approval: Dan, 2026-12-11 ("FULLY BUILD, FIX AND ENHANCE... FULLY WIRED IN AND TESTED").

## Pieces

- Club Arena migration `20261211200557_a_player_is_told_when_a_new_device_signs_in_and_can_sign_out.sql`
  (tables `account_sign_in_devices`, `account_security_events`; functions
  `fn_account_sign_in_device_record`, `fn_account_sign_in_device_notice_result`,
  `fn_account_sign_out_everywhere_record`, `fn_account_sign_in_devices_list`).
- World Hub (draft PR on `wip/player-protection-1211`, merges only after this migration is installed):
  `POST /api/auth/sign-in-device`, `POST /api/auth/sign-out-everywhere`, `GET /api/auth/sign-in-devices`,
  the sign-in hooks (password, magic link / OAuth / email link callback, signup code, Club Commander bridge)
  and the Settings > Account "Where You're Signed In" card.

## Close-out (per the November 24 method)

- Owning source: the new migration (database) and the World Hub routes; no wrapper, cron or repair job.
- Fails before / passes after: `tests/sql/player-protection-2026-12-11/run.sh` step 1 (no record exists before),
  steps 2 to 8 after; World Hub route tests fail on main (routes absent) and pass on the branch.
- Why it was missing: nothing recorded which browsers an account used, and the only device list
  (`user_sessions`) keyed on browser name + raw IP and its Remove did not sign anything out.
- Hardening: `tests/a-sign-in-device-record-stays-off-the-browser.law.test.ts` (no browser write, no device-key read,
  service-role-only functions, no later re-grant); the audit is append-only through `fn_ca_audit_append_only`.

## Known limits

- The first device an account records after rollout is its baseline and gets no notice, so the rollout
  does not message every player at once.
- A sign-in that never reaches a smarter.poker page (a script calling Supabase Auth directly) is not
  reported by the browser, so it gets no notice; Sign Out Everywhere still ends that session.
- Sign Out Everywhere ends every refresh token at once; World Hub API routes refuse the old access tokens
  immediately (`fn_ca_player_session_live` reads `auth.sessions`), while a client reading Supabase directly
  can use an already-issued access token until it expires (at most one hour).
