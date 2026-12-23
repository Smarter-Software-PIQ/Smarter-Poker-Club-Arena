# A paid VIP signup always pays its 25 promo chips (2026-12-17)

**Reported:** Capalot paid the 1 USD VIP signup (2026-12-18 01:51 UTC) and got VIP and 500 Diamonds, but not the 25 chips.

**Cause:** `fn_ca_signup_bonus` still ran the free-promo anti-alt checks after the purchase. `fn_ca_signup_bonus_existing_player` refused him (`older_account_on_this_device`) because an older account had used his household's device. The 2026-12-15 change opened the chips to every paying player, but kept those checks. Separately, since 2026-12-03 the play-through trigger exempted the signup op id, so signup chips landed as ordinary chips.

**Fix (migration 20261218024339):**
- A paid signup pays the 25 chips from the Midway Union promo fund (`fn_promo_disburse`).
- The paid path still refuses for chip dumping, an owner denial, an unverified phone, an account that was already paid, and no paid signup.
- The chips get a `union_promo` play-through grant, like every other union promo.
- A paid signup that is not paid raises a critical `financial_alerts` row (`vip_signup_promo_chips`).
- The owner paid Capalot by hand at 02:34 UTC. Both of his receipts record that payment, so he can never be paid twice.

**Pinned by:** `tests/a-paid-vip-signup-always-pays-its-promo-chips.law.test.ts`.

**Open finding:** Capalot also has an open `CHIP_DUMP` collusion row (02:30 UTC). Its counterpart is a horse, bulll211, that lost 91% of the pot volume over 23 head-to-head pots to him. That row alone would now refuse a paid signup's chips; the new alert makes such a refusal visible rather than silent.
