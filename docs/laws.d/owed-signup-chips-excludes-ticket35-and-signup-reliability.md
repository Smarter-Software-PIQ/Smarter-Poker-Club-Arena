# tests/owed-signup-chips-excludes-ticket35-and-signup-reliability.law.test.ts

`smarter_private.owed_signup_chips(uuid)` must exclude non-free-signup (`ticket35`) players and denied signup-bonus reviews so club owners never receive false-positive "Still Owed 25 Chips" alerts. `public.ca_signup_bonus_reviews.decided_by` must remain nullable for automated denials, and `public.sms_otp_send_log_outcome_check` must accept all send-otp block outcomes.
