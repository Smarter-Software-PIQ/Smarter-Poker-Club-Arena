# One Person Has One Promo Limit

**What was wrong.** A Promo-Only player was held to 0.25/0.50 cash tables but could put the whole promo into one large tournament or spin. The 10x cashout limit was counted per club and per account, so a second one started it again. The shared-device signal had never matched anyone, because the id it compared is minted per account.

**Root cause.** Each limit was attached to one door or one row instead of to the money and the person.

**Fix.** The 50 chip entry limit sits in the ledger hook every tournament charge passes, so no entry door can miss it. Horses, given tickets, cleared promos and depositors are exempt. The 10x limit is worked out in one function, `fn_ca_promo_cap_state`, that the cashout, the player's page and the staff card all read. Who counts as Promo-Only stays `fn_ca_is_promo_only_player`.
