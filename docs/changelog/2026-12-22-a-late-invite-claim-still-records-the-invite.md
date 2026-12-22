# A late invite claim still records the invite (2026-12-22)

Reported: J3TheGoat, a member with no agent role, said Ciara223 signed up from his link and he got nothing.

## What was true

He was paid 500 diamonds and sent the join notice at her signup, and she was placed under his agent. His invite count did not include her: no `club_invite_attributions` row and no `invited_by`.

## Cause

For an email signup the referral exists at the signup instant and the automatic KINGS CLUB join places the player from it half a second later. `fn_club_invite_claim` arrives after that and recorded a late invite only for a member still under the club owner. A member already placed under another agent was answered `already_member` and nothing was written. Nine members since 2026-10-16.

## Fix

`20261222150448_a_late_invite_claim_still_records_the_invite.sql`: the claim also records the invite when the member's automatic placement receipt names the same inviter. The existing redeem keeps the agent and sets `invited_by`. A refused self referral (same device) loses the placement it named, as at every other door. The nine existing members are recorded once from the code on their account, their referral and their membership; the file asserts no chips move.

## Proof

`scripts/ci/test-recorded-referral-placement.py`: the defect on the old claim, then a member's link, an agent's link, another inviter's link, a staff-moved member, a same-device claim, a repeat claim and a long-standing member.
