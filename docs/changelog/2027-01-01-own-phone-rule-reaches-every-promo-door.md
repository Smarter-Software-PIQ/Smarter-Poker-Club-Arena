# The Own-Phone Rule Reaches Every Promo Door

Dan, 2027-01-01: "the rule one phone one device, if its its own phone, and phone number... it should never be flagged."

## Why it broke

1. Each function carried its own copy of "another account used this device", so there was no one place to state the exception. Twelve copies, none with it.
2. The post-award reclaim looped over every open promo grant, not the signup bonus it was written to recover. Nothing in the database limited what an automatic reclaim could take.
3. It was built to alert nobody, and its law test asserted that, so the first sign was a player missing 61 chips.
4. `phone_prefix_burst_14d` called a real mobile number a burner because two other winners shared its first seven digits.
5. An approval did not lift the automatic denial row, so approved players stayed shut out of the daily bonus and free spins.

## What holds it now

- `fn_ca_has_own_phone_and_number` and `fn_ca_evidence_devices` are the one definition; every promo door reads them.
- The trigger `aa_auto_reclaim_takes_only_the_signup_bonus` refuses the money in the same transaction.
- The promo fund owner is messaged whenever a reclaim takes chips.
- A law test reads the newest definition of every door, and a PostgreSQL test replays the incident.
