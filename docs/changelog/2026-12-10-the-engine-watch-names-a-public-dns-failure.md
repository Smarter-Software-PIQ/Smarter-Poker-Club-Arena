# The Engine Watch Names A Public DNS Failure (2026-12-10)

## Why It Broke

The smarter.poker registration expired on December 9. The registrar moved the domain to parking nameservers, so resolvers that picked up the new delegation sent engine.smarter.poker traffic to a parking host that reset the TLS handshake. From 10:34 AM to 12:14 PM Chicago the outside engine watch failed in seventeen episodes (ca_engine_crash_events 52 to 68) with SSL_ERROR_SYSCALL while engine instance 1-459e1022 kept dealing. The failures stopped once resolvers dropped the parked delegation after the owner renewed the domain.

Every alert said the failing component was unknown because the watch only reads the health URL; it had no way to see DNS.

## What Changed

- Migration 20261210052723: a failed health read also reads the smarter.poker NS delegation and the engine A record through dns.google. A delegation other than the Vercel pair is recorded and paged as public_dns_delegation_changed with the nameservers and address seen.
- Server test HorseLeagueHumanField no longer simulates all ~600 standing cards to check what the runner records; it ran nine seconds under its five-minute timeout and failed CI on slow runners.

## Prevention

- Auto-renew is enabled for smarter.poker with a valid payment method; the registration now expires December 9, 2027.
- The Estate Digest reports registration expiry (30-day threshold) and delegation daily (PR 13043).
- Law: tests/the-engine-watch-names-a-public-dns-failure.law.test.ts.
