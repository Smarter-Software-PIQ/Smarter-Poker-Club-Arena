# tests/a-lead-can-never-be-resubscribed-and-no-browser-reaches-lead-capture.law.test.ts

The Facebook lead-capture functions (migration 20261218031046) stay in smarter_private with EXECUTE revoked from PUBLIC, anon and authenticated, are reached only by the lead-capture Edge Function (which reads only SUPABASE_DB_URL), check the key fingerprint first, never re-subscribe anyone who opted out of the marketing list, and create no SMS list row.
