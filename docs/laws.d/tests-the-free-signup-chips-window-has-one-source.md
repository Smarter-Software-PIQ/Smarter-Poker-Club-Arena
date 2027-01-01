# tests/the-free-signup-chips-window-has-one-source.law.test.ts

The free 25 signup chips go to accounts made from December 23, 2026 through January 31, 2027 (Chicago). Both dates live in smarter_private.free_signup_chips_from() and free_signup_chips_until(), every function reads them there, src/config/freeSignupChips.ts says the same dates, and no later migration types either date into a function. The 1 USD VIP 25 chips have no end date and are paid once per player.
