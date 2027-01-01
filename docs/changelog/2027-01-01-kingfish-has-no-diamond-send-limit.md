# 2027-01-01: KingFish has no diamond send limit

The journal trigger already let him through, but both send doors ask `fn_check_anti_farming_gift_cap` first, and `20260908031918` removed his exemption there. He was refused past 2,000 in a minute or 5,000 to one friend in 24 hours. DIAMOND-RULINGS 12 asked for a table the owner controls; `20270101075014` creates `smarter_private.diamond_send_limit_exemptions` with his one row. Limits for everyone else are unchanged, and so are the friendship, balance and refund-hold checks.

Proof: the migration ran twice on a scratch Postgres holding the cap function (KingFish refused at 100,000 before, allowed after; another account still refused at 5,001 and 2,001). No production send was made.
