# tests/a-check-never-types-a-password.law.test.ts

No browser check finds or fills a password field: a Playwright trace from this public repository keeps typed values in plain text. A check signs in through Supabase from Node and seeds the session, and a seeded session that lands on sign-in fails by name instead of being typed over.
