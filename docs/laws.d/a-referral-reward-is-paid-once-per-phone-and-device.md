# tests/a-referral-reward-is-paid-once-per-phone-and-device.law.test.ts

redeem_referral_code locks the code row before max_uses, requires a verified phone and a known device, refuses the code owner's own phone or device, and claims each phone and device once in ca_referral_reward_identity_claims before any redemption or diamond credit (20261211034146; proof tests/sql/referral-identity-2026-12-10/run.sh).
