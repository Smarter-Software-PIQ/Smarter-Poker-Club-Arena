# 2026-12-10 security follow-ups (lane W3-C)

## Referral reward: once per verified phone and device (20261211034146)

`redeem_referral_code` paid 100 diamonds to the new account and 100 to the
code owner, limited only to one redemption per account, and compared
`max_uses` against an unlocked row. One phone could open any number of
accounts and farm a code it also owned, and two concurrent redemptions of a
nearly full code both paid.

Now the code row is read `FOR UPDATE` before `max_uses`, and the signup
promo's identity rule is reused: a verified phone
(`ca_signup_promo_verified_phones`) and a known device
(`anti_cheat_device_sightings`) are required, the code owner's own phone or
device is refused, and each phone and device is claimed once in
`ca_referral_reward_identity_claims` (a subtransaction, so a refused attempt
leaves nothing behind). Amounts, credits and idempotency keys are unchanged.
`referral_redemptions` held 0 rows, so nothing to settle.

Proof: `tests/sql/referral-identity-2026-12-10/run.sh` (production's body
from the capture; md5 equals production's). Before: a second account on the
same phone, on the same device, on the owner's phone and with no phone all
paid, and a `max_uses = 1` code redeemed at once paid twice. After: all
refused, the race pays once, a second install is refused by the pin. Law:
`tests/a-referral-reward-is-paid-once-per-phone-and-device.law.test.ts`.

Note for the product: a referral now needs the referee's phone confirmed (the
same step the signup promo already asks for). The refusal says so
(`referral_phone_required`).

## Home group staff helper: callers ask only about themselves (20261211034150)

`fn_home_is_group_staff(p_caller, p_group_id)` has ignored `p_caller` for
browser roles since 2026-08-31, but stayed an anon/authenticated-callable
definer. It backs 15 policies on 9 home-games tables and the
`home_game_members` view, so it could not be revoked. A new
`fn_home_caller_is_group_staff(p_group_id)` asks about `auth.uid()` only;
every policy and the view call it (each policy's pre-image md5 pinned), and the
two-argument helper is revoked from PUBLIC, anon and authenticated. Law:
`tests/home-group-staff-is-asked-only-about-the-caller.law.test.ts`.

## Offline page under the hub's enforced script policy

World Hub now enforces `script-src` (hashes) and `script-src-attr 'none'`.
`public/offline.html` lost its `onclick` and its unhashed inline script: one
constant inline script (hash listed by World Hub) wires Try Again and the
reload on `online`. Law: `tests/the-offline-page-runs-under-the-hub-csp.law.test.ts`.
