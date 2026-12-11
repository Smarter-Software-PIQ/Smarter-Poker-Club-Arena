# tests/the-world-hub-join-contract-holds.law.test.ts

The RPC signatures World Hub's signup and join paths call (fn_join_club_atomic, fn_club_invite_claim, fn_club_invite_pending, fn_club_invite_resolve, fn_settle_signup_referral) keep their exact names, order, types and defaults as the byte-identical contract fixture shared with World Hub, and a join with no invite argument still reads the recorded claim and tells the inviter (Dec 3 #3612 regression).
