# The Client Asks One Place Who Is VIP

Date: 2026-12-23. Client half of `20261223065216`. The migration must be installed first.

## How It Was

The table client worked VIP out from the profile row in seven places, and they did not agree. `SettingsPanel` and
`TableMenu` read `is_vip` with no expiry and `profiles.tier`, a column that never held VIP; the hamburger menu and the
profile page read `is_vip` with no expiry. An expired member kept the premium designs there until the nightly job cleared
the flag. None of them could know about the free first week or a pass.

## What Changed

- `src/services/vipEntitlement.ts` is the only file that calls `fn_my_vip_entitlement`. It checks that the answer is
  about the signed-in player, drops a held answer at its own end time, and throws when the server did not answer.
- `useVIPStatus` returns `isVIP` (the table features are open: VIP, Lifetime, the free week, a pass), `isMember` (a paid or
  Lifetime membership), `known` and `refresh`. The squeeze, Auto Run Rabbit Hunt, the previous-hand rabbit hunt note, the
  table settings and Table Studio read it.
- `VIPService.checkVIPStatus` and the throwable allowance take what is used and what is left from the same answer, in place
  of three queries and a client copy of 500.
- Unknown is its own answer. Until the server has spoken nothing is granted and no "Get VIP" is shown: a VIP switch asks
  again, a premium design shows Checking or Unavailable as it already did for purchases, and the avatar gallery says the
  status could not be checked.
- Membership (badges, member avatars, other players' rows) stays with `utils/vipStatus`, expiry included. The hamburger
  menu and the profile page use it now.

No screen, layout or price changed. The new module is not in the first load.

## What Guards It

`tests/who-is-vip-has-one-answer.law.test.ts` (one caller, no profile read on a table surface, nothing in the app shell),
`tests/unit/aFailedVipReadIsNotADowngrade.test.tsx`, `tests/unit/throwableAllowance.test.ts` and
`tests/unit/ThemeSettingsModalHardening.test.tsx`.
