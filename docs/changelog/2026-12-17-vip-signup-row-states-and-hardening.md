# 2026-12-17 Sign Up For VIP row: one server answer, every state, and hardening

Dan, 2026-12-17: the top setting in both hamburger menus is "Sign Up For VIP",
offering the $1 first month with 25 Chips and 500 Diamonds, and "THEY SHOULD
BOTH SAY $1". This change makes the Club Arena row read the server's
`menuOffer` (`GET /api/store/vip-membership-status`, contract version 1) and
covers every state it can be in.

## What changed

- `src/lib/vipMenuOffer.ts`: strict parser, the visibility rule, the wording
  variant (fnv1a32, contract vectors pinned), the contract words and the
  destinations for intro, verify, comeback, regular, update_card,
  term_ending, unknown, native and signed-out visitors.
- `src/hooks/useVipMenuOffer.ts`: one cache per account, re-read on drawer
  open when the answer is older than 60 s, dropped when the header's live
  VIP state changes or `smarter_poker_vip_sync` arrives.
- `src/components/vip/VipSignupPlate.tsx` (+ module CSS): the row. The pill
  sits on its own line under the text; update_card is red (LED strip, line,
  pill). Native shows no price and opens the in-app membership tab.
- `src/lib/vipSignupRowTracking.ts`: `capture(...)` plus a keepalive POST to
  `/api/store/analytics-events` (`store_vip_signup_row_viewed` / `_tapped`).
  Neither can block the tap.
- `src/lib/arenaDisplay/vipUsd.ts`: the one place Club Arena writes "$".
  `arenaDisplayText` keeps "\u2060$" before a digit and strips every other
  dollar. The per-element `data-usd-price` marker is gone. VIP prices in
  useVipIntroEligibility, MembershipTab, bankrollChallengeRules and
  BankrollChallengePage now say "$1" / "$20"; diamond packs are unchanged.
- Signed-out visitors can open the menu (`/help` and `/legal*` render
  `GlobalHeader` without AuthGuard), so they get the public catalog offer
  with a sign-in redirect, shown only after `getSession()` confirms there is
  no session.

## What broke, how, why it could happen, what now prevents it

1. **A failed renewal had nowhere to go.** The row offered checkout to a
   player whose renewal failed; checkout refuses `ACTIVE_SUBSCRIPTION_EXISTS`,
   so the tap was a dead end. It could happen because the client decided the
   state from one `is_vip` flag and the server never named `past_due`. Now the
   server names `update_card` and the row goes to the card page.
   Pinned: `tests/the-vip-signup-row-reads-one-server-decision.law.test.ts`
   (law 1), `tests/unit/vipSignupRow.test.tsx`.
2. **The row read VIP once and ignored expiry.** A one-shot `isVIP`/`vipKnown`
   read missed an expired term and never re-read after payment. Now the hook
   uses `resolveActiveVip(flag, expiresAt)`, re-reads on open after 60 s and
   drops the cache when VIP state changes. Pinned: law 2 and the hook tests.
3. **Copy and decisions drifted between the apps.** Each app wrote its own
   words and rules. Now both follow the contract's words, variant and
   destinations, and the vectors and words are pinned. Pinned: law 3.
4. **A forgotten price was silently stripped.** The `data-usd-price` marker
   had to be added on each element; a price outside one lost its "$" with no
   error. Now the price carries its own mark (`vipUsd`), only five files may
   import it, and every other dollar is stripped and refused by CI.
   Pinned: `tests/arena-dollar-signs.law.test.tsx`,
   `tests/the-club-arena-shows-no-dollar-sign.law.test.ts`,
   `tests/unit/vipPricesRenderWithDollar.test.tsx`, law 4 (exact price; a
   price that differs from the words reads as unknown).
5. **Found while building: an escape lost in the display regex.** Writing the
   pattern through a heredoc collapsed `\\u2060\\$(?=\\d)` and stripped the
   price. Pinned by the `formatPopupText(line)` and render assertions above.
6. **A visitor row could flash for a signed-in player.** While the session
   loads, `userId` is null. The visitor read now checks `getSession()` first
   and shows nothing when a session exists. Pinned: visitor tests in
   `tests/unit/vipSignupRow.test.tsx`.

## Not built

The lobby VIP plate: the middle lobby strip is retired by owner ruling
(`tests/an-advert-is-a-picture.law.test.ts:61`,
`src/pages/ClubHomePage.tsx:6705-6706`).
