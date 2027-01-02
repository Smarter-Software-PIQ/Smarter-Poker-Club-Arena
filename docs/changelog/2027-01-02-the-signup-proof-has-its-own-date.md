# The Signup Proof Has Its Own Date

The signup bonus for everyone ended at 11:30 PM on January 1, 2027, Chicago, as it was built to. `scripts/ci/test-recorded-referral-placement.py` signed its players up at the moment it ran, so from that minute every database pull request failed on it, whatever it changed.

Four of its sign-ups ask for that bonus. They now happen on December 20, inside the offer. Nothing about the offer changes, and every other check in the proof still uses today's clock.
