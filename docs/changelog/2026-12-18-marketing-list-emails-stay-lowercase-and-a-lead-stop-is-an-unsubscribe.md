# Marketing list emails stay lowercase, and a lead STOP is an unsubscribe (2026-12-18)

## Why

Owner, 2026-12-18, approving the Facebook lead work: "GO BACK THROUGH EACH ONE, FIGURE OUT WHY IT BROKE AND HOW. THEN HARDEN EACH AND EVERY ONE OF THE ISSUES THAT YOU FIXED SO THEY CAN'T BREAK OR REGRESS AGAIN!"

Migration 20261218031046 (Facebook leads join the marketing list) promises that nobody who opted out is put back on the list. After it went live, a test against production inside a transaction that was rolled back (DML only, ended by RAISE, nothing kept) checked that promise end to end. Adding, repeating and STOP all behaved. Two ways round the promise turned up, both outside the lead functions:

1. **Capital letters.** `public.newsletter_subscribers` keys a person on `UNIQUE (email)`, and that is case-sensitive. An opt-out stored as `Name@Example.com` did not stop a lead `name@example.com` from being added again (`mixedcase_optout_readd=added`), and a STOP for the lowercase address missed an active capitalised row. Every writer happens to lowercase today and no row has a capital letter (0 of 123, measured), but that was a habit of each writer, not a rule of the table.
2. **A STOP the rest of the site did not recognise.** The lead STOP set `is_active = false` but kept `source = 'facebook_lead_ad'`. The World Hub "keep me subscribed" link refuses to re-activate only `unsubscribe`, `resend_complaint` and `resend_bounce` sources, so a lead who replied STOP and later clicked a stale keep link from an older email would have been re-subscribed.

## What changed

- `supabase/migrations/20261218135730_marketing_list_emails_stay_lowercase_and_lead_stop_is_an_unsubscribe.sql`
  - `trg_newsletter_subscribers_a_lowercases_email` (BEFORE INSERT OR UPDATE OF email) lowercases and trims every address, and the validated CHECK `newsletter_subscribers_email_is_lowercase` refuses anything else. `UNIQUE (email)` is now in effect case-insensitive. The trigger's name sorts before `trg_newsletter_subscribers_blocks_suppressed_sms`, so the SMS-suppression guard also sees the normalized address.
  - `smarter_private.fn_lead_capture_unsubscribe` writes the record the site's own unsubscribe writes: `is_active = false`, `unsubscribed_at`, `source = 'unsubscribe'` (a complaint or bounce source is kept). The ad the lead came from stays in `smarter_private.lead_contacts`.
- `tests/a-lead-can-never-be-resubscribed-and-no-browser-reaches-lead-capture.law.test.ts` pins both.

## Proof

- Scratch Postgres 16 with the production shape of `newsletter_subscribers`: both migrations applied, then a capitalised opt-out blocks a lowercase lead, a capitalised insert is stored lowercase, a STOP turns any source but complaint or bounce into `unsubscribe`, and the existing law test still passes.
- The migration carries an install-time probe that runs these same three checks on the live table inside a subtransaction that is always undone; with the STOP change removed, the probe raises and the whole migration rolls back (tried on the scratch database).
- Production after install: the rolled-back end-to-end test is run again and the result is recorded in the pull request.
