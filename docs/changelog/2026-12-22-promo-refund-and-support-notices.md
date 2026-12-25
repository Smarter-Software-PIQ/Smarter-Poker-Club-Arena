# Promo refund, review and support notices in plain words

Owner request, December 22, 2026 (Dan): plain words everywhere players read about promo chips.
#14020 reworded the gift, unlock and expiry notices. Migration `20261222235704_promo_refund_and_support_notices_say_it_in_plain_words.sql`
rewords the three it did not cover, by replacing each function with its current body and new
sentences:

- `fn_ca_promo_emit_refund_notice`: "10 Of It Is Promo Chips, And You Still Need To Pay The Same
  Fees To Cash Them Out." A part from an ended promo "Went Back To The Promo Fund".
- `fn_ca_promo_integrity_release_notice`: "Your Chip Review Is Finished".
- `fn_ca_promo_notice_support_override`: "Support Updated Your Promo Chips".

Words only. Amounts, types, recipients, links, receipts and dedupe are unchanged, no sent notice is
rewritten, and each live body is checked before and after it is replaced.
