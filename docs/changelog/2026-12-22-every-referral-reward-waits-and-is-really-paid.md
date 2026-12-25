# Every referral reward waits for a verified member, and is really paid (2026-12-22)

Owner rule: no referral bonus before the new player has verified phone and email and joined the KINGS CLUB. The 10 promo
chips already waited (20261222164106). The 500 and 100 Diamond reward paid at the email confirmation alone. It now waits
for the same three things. The referral itself is still recorded at once, because club placement reads it.

**What was broken, read from production.**

- A settlement running inside a player's own request was refused by the balance guard
  (`profiles.diamonds is server-managed`, 42501) and only logged: 14 times in 24 hours. The web app's later call to the
  settlement endpoint rescued most of them.
- Verifying a phone then marked the referral completed without paying it, so the failure looked like a success. Ten
  referrals said completed with no credit to anybody: rioux, fidelcashflow, MeepMeep, Timmy2bet, sleedogg19, Johnc1969,
  168Johnny, Stacktheif1, Felted84, Quaker.
- A signed-in browser could write rows in `public.referrals`, naming any referrer.

**Root fix (20261222202526).** The settlement is the only writer of `completed`, issues the award as the server and
restores the caller's identity, and is called by each of the three facts. Browser write grants on the table are gone.

**Settled.** Eight of the ten are fully verified members: kingfish 2,500, Probyourmom 500, twin2983 500, burls 500, and
100 to each friend, 4,800 Diamonds in all. rioux and Quaker have no verified email yet; theirs pays when they verify.
Nothing already paid changes and no chips move.

**Proof.** `scripts/ci/test-referral-reward-settlement.py` (34 checks, before and after, on the production bodies) and
`tests/every-referral-is-paid.law.test.ts`.
