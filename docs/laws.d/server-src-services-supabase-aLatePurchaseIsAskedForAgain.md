# server/src/services/supabase/aLatePurchaseIsAskedForAgain.law.test.ts

A purchase (tournament rebuy, re-entry, add-on, cash buy-in, Horse cash rebuy) or a seat move whose reply is late is sent again only when the request names its own receipt, every engine caller names it, and a refusal is never believed while another copy is open (2026-12-26). One charge per purchase is proved on PostgreSQL by scripts/ci/test-a-late-purchase-is-charged-once.py and the last section of scripts/ci/test-rebuy-never-pauses-the-tournament.py.
