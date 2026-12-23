# A Browser Check Never Types A Password

**What was wrong.** Three customization suites, the Daily Missions page object
and `global-setup.ts` each fell back to typing the test account's password into
the live sign-in form when a seeded session bounced to `/auth`. Failed runs
upload Playwright traces from this public repository, and a trace keeps every
typed value and request body in plain text (GitHub masks logs, not artifacts).
The accounts are disposable, so the exposure was small, but the fallback also
turned "a live session was lost" into a passing run.

**Why it happened.** The suites first signed in through the Hub's form. When
session seeding replaced that, the form was kept as a fallback in each copy.

**The fix.** The fallbacks are gone. `assertStillSignedIn()` names a lost
session and fails. `global-setup.ts` needs the public Supabase settings to sign
in; without them it runs signed out, as it already did without credentials
(and fails when `E2E_REQUIRE_AUTH=1`). Pinned by
`tests/a-check-never-types-a-password.law.test.ts`.
