# tests/the-front-door-and-retention-migrations.law.test.ts

The front door and retention migrations keep their safety properties: Supabase
Auth's before-user-created hook (20261211213330) starts in observe mode, fails
open on its own error, judges only self-service email signups and is
executable only by supabase_auth_admin; the CSP sample and signup pass RPCs are
service-role only and refuse query strings, raw addresses and raw emails; the
hourly retention sweep (20261211213411) deletes only the listed disposable
tables, keeps rake_attributions audit rows and every money, ledger and hand
row, changes append-only audit tables only through their erasure path and
scrubs the copy, is owner-only and bounded, and is scheduled outside the
:50-:03 break window with its periodic-work reason.
