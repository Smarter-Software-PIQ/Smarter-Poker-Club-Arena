# A Deposit Cashed Out Unplayed Is No Deposit

**What was wrong.** A Promo-Only player could buy 25 chips or more, cash the same chips out without playing, and stay a depositor for good: no small stakes limit, no 10x limit, no owner approval and no 15th. Nobody had used it since the promo cashout rules went live.

**Root cause.** The deposit rule takes back sales that are claimed before play, and it listed the claim categories. A cashout leaves the wallet as an escrow hold, which was not on that list. The tests took chips back by claim only.

**Fix.** `fn_ca_unplayed_cashouts` counts approved cashouts of chips bought since the last play. `fn_ca_net_deposits` takes them off and `fn_ca_promo_cap_state` leaves them out of the 10x limit, because they are the player's own chips. It counts from installation, so no past cashout changes anyone's side.
