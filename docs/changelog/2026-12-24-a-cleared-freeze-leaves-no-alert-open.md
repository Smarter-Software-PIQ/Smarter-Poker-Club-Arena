# A cleared freeze leaves no alert open, and free signup chips say what they are

2026-12-24. Two lines of the morning summary, traced and fixed where they happen.

## Two drift incidents open past their deadline

Emergency freeze 435ce88e was opened by the money tripwire on 2026-12-23 at 17:46:00Z and cleared at 18:29:20Z. `fn_ca_emergency_money_freeze_open` files one critical alert and `fn_ca_emergency_money_freeze_clear` files a second. Nothing resolved either, so alerts 8e6977d8 and b69fa9a3 and their drift incidents f6aa21b2 and e7725d51 stayed open. Every freeze since the function was written (20261211141935) would have left the same two rows.

The clear now resolves the alerts of the freeze it has just cleared, in its own transaction. The statement trigger that already carries an alert's resolution to its incident closes the two incidents. The standing rows are closed by the same statement shape; on production, in a transaction that was rolled back, it resolved 2 alerts and both incidents closed as `verified_remeasured`.

Not changed: who may open or clear, the reason rule, the second factor, the freeze row, and the tripwire. The cause of the freeze itself (Horse funding counted as money leaving the house) was fixed by 20261223203638, 20261223231017 and 20261224035139, all installed.

## Three promo payments reported as paid twice

corpusmilti, froggyxx420 and chillylopez each hold two 25 chip grants: the free December signup chips (key `kingfish-signup-bonus`) and the 1 USD VIP signup chips (key `vip-signup-challenge-chips`). That is what 20261223203314 gives a December signup. Both were written with the note "VIP Signup - 25 promo chips ...", and the daily promo rule check reads one note paid twice to one player in one club as a duplicate.

The free December grant now carries (migration `20261224162943`, its own file so it joins the signup proof chain) the note "December Signup - 25 free chips ...". Amount, key, wallet and every refusal are unchanged. The ledger is append-only, so the notes already written stay as they are. The rule check (`fn_sp_digest_promo_chips`) therefore tells the two grants apart by their key and counts the VIP stack grant on its own; the same grant paid twice is still reported. On production's rows for 2026-12-23 the old clause reports 3 duplicates and the new one 0.
