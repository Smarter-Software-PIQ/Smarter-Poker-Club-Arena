# tests/the-static-origin-sends-its-security-headers.law.test.ts

The one publisher installs the reviewed static-origin Caddy config (compare-and-swap, config test before reload, previous bytes back on failure) and then reads Strict-Transport-Security, X-Content-Type-Options and Referrer-Policy back from https://ca-static.smarter.poker; the hourly audit reads them too, and "could not read" is exit 3, never "missing" and never "present".
