# tests/a-jackpot-closure-is-promo-only-for-its-promo.law.test.ts

A `bbj_promo_sweep` row that closes a whole jackpot pool counts as promo only for its `bbj_promo` part, by one rule (`smarter_private.bbj_promo_part_of_sweep`, migration 20270101040856) that both promo readers ask. Every closure reason a migration writes must be one that rule lists; an unlisted reason counts in full, so the alert fires. Alerts 466928 and 466929 reported 158 returned openings of 100 as missing promo.
