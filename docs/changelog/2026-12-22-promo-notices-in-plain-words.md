# Promo notices in plain words

Owner request, December 22, 2026 (Dan): players find the promo chip rules confusing. The rules
page and wallet were reworded first; this is the wording of the in-app and push notices.

Migration `20261222192437_promo_notices_say_it_in_plain_words.sql` replaces three functions with
their current bodies and new sentences: `fn_ca_promo_emit_notice`,
`fn_ca_promo_notice_profit_unlocked` and `fn_ca_promo_send_expiry_reminders`.

A gift of 25 now reads: "You Got 25 Free Chips. Pay 50 In Fees To Cash Out Your Winnings, 100 To
Cash Out The Chips."

Words only. Amounts, targets, milestones, dedupe keys, recipients and grants are unchanged, and no
notice already sent is rewritten. Each function's live body is checked before it is replaced.
