# Facebook leads join the marketing list (2026-12-18)

## Why

Owner, 2026-12-17 20:54 Chicago: "HOW DO WE MAKE SURE THAT ALL THE CONTACTS WE ARE CAPTURING, AND TEXTING ME GET ADDED TO OUR CONTACT / EMAILING / MARKETING LIST?" Approved the database change the same evening: "YES APPROVED".

Smarter.Poker's Facebook lead ads (run in the business partner's Meta business) collect name, email and phone through an Instant Form. A watcher on the owner's Mac Studio (`~/.smarter-poker/lead-watcher`, outside this repository) checks the form every 2.5 minutes, texts the owner each new lead and sends the welcome email. Until now those contacts reached nobody's list.

## What changed

- `supabase/migrations/20261218031046_lead_capture_adds_facebook_leads_to_the_marketing_list.sql`
  - `smarter_private.lead_contacts`: each real lead's name, email, phone, ad, submit time, list status and matching player account, keyed by the Meta lead ID.
  - `smarter_private.lead_capture_keys`: SHA-256 fingerprints of the keys allowed to use the door; `revoked_at` cuts one off.
  - `smarter_private.fn_lead_capture_upsert`, `_unsubscribe`, `_stats`: add a lead (to `public.newsletter_subscribers` with source `facebook_lead_ad`, plus the contact row), opt an email out, read totals. EXECUTE revoked from PUBLIC, anon and authenticated.
- `supabase/functions/lead-capture/index.ts`: the only caller. Passes the watcher's `x-lead-key` through to the functions over the runtime's own `SUPABASE_DB_URL`. Deployed with `verify_jwt: false` because the caller is a machine; the key is its credential and is checked in the database.
- `tests/a-lead-can-never-be-resubscribed-and-no-browser-reaches-lead-capture.law.test.ts`.

## Rules it keeps

- Nobody who unsubscribed is re-subscribed: the add function only inserts, `ON CONFLICT (email) DO NOTHING`. A STOP from someone not yet on the list records an opt-out row, so a later add of that email is refused too.
- Existing list contacts (the owner list of 2026-11-18) are left exactly as they are.
- Phones are kept with the contact but never put on an SMS list: the form does not ask permission to text, and marketing texts without it are unlawful (TCPA). `sms_marketing_consent` is false until a form adds that consent.
- The watcher reads the Support@Smarter.Poker inbox read-only every 15 minutes and calls `unsubscribe` for any reply that says STOP or asks to unsubscribe.

## First design, refused, and why

The first draft granted the three functions to `anon` and let the watcher call them with the publishable key plus its secret. `scripts/ci/check-definer-authorization.mjs` rule 5 forbids an anon-executable SECURITY DEFINER writer with no allowlist, and the production guard refused the hand-applied migration (CLAUDE.md section 2 rules 11 and 12). Moving the functions into `smarter_private` behind the Edge Function keeps every browser role out and needs no service key on the Mac.

## Proof

- Scratch Postgres 16 with the production shape of `newsletter_subscribers` (unique email, the SMS-suppression trigger, both foreign keys, RLS): migration applied twice in one transaction each; 25 behaviour checks pass, including anon and authenticated refused on all three functions.
- The law test fails on a browser grant and on an `ON CONFLICT ... DO UPDATE SET is_active = true`, and passes on this file.
- Live verification after install is recorded in the pull request.
