# tests/kingfish-sends-diamonds-without-a-limit.law.test.ts

KingFish has no limit on the diamonds he can send (Dan, 2027-01-01). He is a row in `smarter_private.diamond_send_limit_exemptions`, which `fn_check_anti_farming_gift_cap` reads before every amount limit. No later migration may rewrite that function without the table, or remove the table or his row. Everyone else keeps the limits.
