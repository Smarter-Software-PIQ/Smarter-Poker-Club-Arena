# Shared links credit their sender (2026-12-22)

Companion to `2026-12-22-a-join-reads-the-referrer-saved-at-signup.md`.

- Profile Referral panel: it shared a random `referral_codes` code signup cannot read, and counted `referral_redemptions`, which has no rows, so everyone saw 0 while 229 referrals were on record. It now shares the player number to Create An Account and counts `public.referrals`.
- Agent invite: no longer falls back to a raw user id, which signup cannot read. No number and no short link means no link.
- Bare `/invite`: a signed-out friend goes to signup, not login.

## Not changed

`fn_claim_referral_milestone` still counts `referral_redemptions`, so no milestone bonus can be claimed. Correcting it would release bonuses for past referrals, so it is the owner's decision. The panel locks milestones on the same count and promises nothing the server refuses.
