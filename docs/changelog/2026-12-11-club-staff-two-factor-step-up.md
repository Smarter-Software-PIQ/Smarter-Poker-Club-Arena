# 2026-12-11: Club Staff Can Turn On Two-Factor, And A Guarded Door Asks For The Code

## Why

Migration `20261211030036` put `fn_ca_require_second_factor()` on ten club
staff doors (`fn_admin_remove_player_chips`, `fn_club_bank_send`,
`fn_club_bank_reverse`, `fn_owner_wallet_claim_back`, `fn_club_set_member_role`,
`promote_member`, `transfer_club_ownership`, `fn_admin_update_agent`,
`fn_agent_set_player_rakeback`, plus the platform-admin scope). Once a role's
row in `public.staff_second_factor_policy` is ON, those doors refuse an aal1
sign-in with SQLSTATE `P0428 SECOND_FACTOR_REQUIRED`. Every Club Arena row was
installed OFF because there was no way for an owner, co-owner or admin to enrol
an authenticator or reach aal2: ON would have locked every one of them out.

World Hub's second factor is a texted code (`pages/api/auth/mfa/*`,
`user_mfa_factors`) that never reaches the Supabase JWT, so it cannot satisfy
`fn_caller_has_aal2()`. This change uses Supabase Auth TOTP MFA, which is what
puts `aal = 'aal2'` in the signed token.

## What changed

- `src/lib/secondFactor/totp.ts`: the factor logic, no React, no transport:
  find the verified TOTP factor, enrol (clearing a half-finished unverified one
  first), challenge and verify. The authenticator secret is shown once in the
  dialog and never stored, logged or sent anywhere else; `mfa.verify` in
  supabase-js saves the aal2 session (the SDK stays the one session writer).
- `src/lib/supabase.ts` (`sendRest`): a 4xx answer from `/rest/v1/rpc/*` goes to
  `src/lib/secondFactor/stepUpFetch.ts`, loaded lazily. When the body is the
  P0428 refusal it opens the prompt; only after a code verifies does it send the
  same request again, exactly once, with the aal2 token. A cancelled prompt or a
  wrong code returns the original refusal to the screen; a second refusal never
  opens a second prompt. Several doors refused together share one prompt.
  Retrying is safe: the guard is the first statement of each door, so the
  refused call rolled back before anything moved, and the resent body
  (idempotency keys included) is identical.
- `src/components/security/SecondFactorDialog.tsx`: the console popup in its
  #SmarterDesign dress. Enrolled: 6 digit code. Not enrolled and a door asked:
  explains why, then QR code, manual key and code. Wrong code: refusal shown,
  nothing retried.
- `src/components/security/SecondFactorSettings.tsx` on Club Settings (owners,
  co-owners, admins): a #SmarterDesign section reading
  `fn_ca_my_second_factor_status()`: Two-Factor On/Off, This Sign In
  Confirmed/Not Confirmed, Club Rule Required/Not Yet Required, with Turn On
  Two-Factor or Confirm This Sign In.
- The smarter-design render harness stub answers `auth.mfa` and
  `fn_ca_my_second_factor_status` (demo values only) so the states render.

No policy row is switched on. No migration.

## Tests

- `tests/unit/staffSecondFactorStepUp.test.ts` drives the real client through a
  stubbed network: refused -> step-up -> retried exactly once with the aal2
  token; step-up not finished -> no retry; second refusal -> no second prompt;
  other refusals -> no prompt; two refusals -> one prompt. 5 of 6 fail on main.
- `tests/unit/secondFactorDialog.test.tsx`: wrong code hands back nothing,
  right code hands back aal2 once; an unenrolled account is offered enrolment
  (QR, manual key, verify); Settings shows nothing to non-staff and Off -> On.
