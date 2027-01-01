# A gift asks what may be given after it holds the wallet (2027-01-01)

Purchased Diamonds are never gifted. `send_stream_gift` asked how many Diamonds a player may gift and only then locked the
wallet, so two gifts sent at the same moment both got the same answer. A player with 100 reward and 100 purchased Diamonds
could send both hundreds. The pack went on counting 100 over an empty wallet, and the next 100 reward Diamonds won regular
chips on a Diamond Spin. No Diamond or chip was created.

Migration `20270101165802` locks the two wallets first, then asks about a repeat, the sending limits and the giftable
balance, and tells the packs after the debit. It needs `20270101034500` first. Nobody had ever sent a stream gift, and no
pack counted more than its wallet, so nothing has to be put right.

**Why it was missed.** The balance itself was always safe: the debit asks for it again. The question about purchased
Diamonds was added in front of the lock, and every test sent one gift at a time.

**Every other door was read in production on the same day.** These take Diamonds from a wallet, and each locks it before it
asks: `deduct_diamonds`, `add_diamonds_to_balance`, `fn_diamond_purchase_refund`, `send_wallet_diamond_transfer`,
`fn_poker_diamond_reserve`, `fn_poker_diamond_top_up`, `fn_poker_diamond_tournament_custody_add`, `fn_offerwall_settle`
(World Hub) and `fn_ca_burn`. The burn did not tell the packs; `20270101073551` closes that.
`tests/a-gift-asks-after-the-lock.law.test.ts` refuses a new one that forgets either step.
