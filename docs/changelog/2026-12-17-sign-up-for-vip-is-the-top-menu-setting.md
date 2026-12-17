# Sign Up For VIP is the top setting in the hamburger menu (2026-12-17)

Dan, verbatim: "the top setting under both the world hub page, and the poker
arena page in the hamburger menu's should be 'sign up for vip'. where they are
offered the $1 Monthly VIP for the first month 25 Chips & 500 Diamonds."

## What changed

- `src/components/navigation/HamburgerMenu.tsx`: a `vipSignupPlate` button is
  the first row of the drawer, above Table Studio, for every signed-in player
  the profile read has confirmed is not a VIP member. A member never sees it,
  and nobody sees it before that read answers.
- It opens `VIP_MEMBERSHIP_PURCHASE_PATH` (the membership tab with the Monthly
  plan in view), the one place a checkout starts. No new checkout path.
- The line under the title is the server's answer from
  `useVipIntroEligibility`: the 1 USD first month with 25 Chips and 500
  Diamonds for an eligible account, the verify-contact line or the regular
  price for an account that does not qualify, and no price when unknown or
  inside the native app.
- `HamburgerMenu.module.css`: the plate (gunmetal face, gold rim, crown
  medallion, chrome lettering, gold LED strip).
- `tests/unit/hamburgerMenuLaw.test.ts` section 7 pins placement, the
  not-a-member gate, the destination and the four lines.

The World Hub drawer carries the same row above Notifications
(`src/components/ui/VipSignupMenuRow.jsx` in that repository).
