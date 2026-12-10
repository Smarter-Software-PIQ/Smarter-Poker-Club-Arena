# The static origin sends its security headers (2026-12-10)

## Finding

An OWASP ZAP passive scan on 2026-12-08 (Medium) found that
`https://ca-static.smarter.poker` sends no Strict-Transport-Security, no
X-Content-Type-Options and no Referrer-Policy, although `infra/ca-origin/Caddyfile`
declares all three. Re-read on 2026-12-10: the origin sends only
`X-Robots-Tag: noindex, nofollow` on `/` and `/build-info.json`.

## Cause

Nothing installs the reviewed config. `publish-to-origin` in
`publish-club-arena-transaction.yml` moves `/srv/club-arena` and never touches
`/etc/caddy/Caddyfile`. The only job that writes it is
`bootstrap-record-gateway` (component `private-record-bootstrap`), which is held
and has never run. The host therefore still runs the bytes observed on
2026-10-27 (sha256 `cbf77db4...`, kept in
`infra/ca-origin/private-record-gateway.caddy-preimage`), which carry no
security headers. The headers in `infra/ca-origin/Caddyfile` were a declaration
with no route to the host.

## Fix

- `private-record-gateway.caddy-preimage` (the site config the host runs) and
  `Caddyfile` (its gateway successor) both declare
  `Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"`
  (the exact value https://smarter.poker sends), `X-Content-Type-Options
"nosniff"` and `Referrer-Policy "strict-origin-when-cross-origin"`.
- `publish-to-origin` gains "Install the reviewed origin web server config",
  after the bundle is verified and after its rollback step. It pipes
  `.github/scripts/origin-config-install.sh` over the existing pinned SSH
  session. The installer is a compare-and-swap: it replaces the host file only
  when its bytes are the observed 2026-10-27 config, runs `caddy validate`
  before the swap, reloads, proves the headers locally, and puts the previous
  bytes back if the reload or the proof fails. An unknown host file is left
  untouched (`refused-unknown-host-config`).
- "Verify the origin sends its security headers" reads them from outside with
  `.github/scripts/origin-security-headers.sh`: exit 0 present, 1 missing,
  3 could not read. Both steps only record; "Hold this publication to the
  origin config it installed" fails the job last, after the publisher verdict
  evidence is uploaded, when the config is installed or current and the
  headers are missing, or when a put-back failed. A refused install never
  fails a bundle publication; the hourly audit stays red on it.
- `origin-contract.sh` (hourly `production-integrity-audit.yml`) runs the same
  reader and names "could not read" separately from "missing".
- No frame policy at the origin: the World Hub rewrite passes origin response
  headers through (the origin's `X-Robots-Tag` arrives at
  `smarter.poker/hub/club-arena/`), and the World Hub already sends
  `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'`, which the
  sanctioned same-origin HubFrame already lives with.

Pinned by `tests/the-static-origin-sends-its-security-headers.law.test.ts`.

## What players notice

Nothing. Players reach the bundle through smarter.poker, which already sends
the same three headers with the same values; the direct origin now matches.

## Follow-Up: The Host Was Already Running The Gateway Config

The first publish after the merge (run 48503253852, bundle 3ff0fcc899) reached the
installer, which refused: `refused-unknown-host-config`, host file sha256
`e0193cd9...` (5,610 bytes). The guard did its job; nothing on the host changed.

That hash is `infra/ca-origin/Caddyfile` exactly as of 81f95acbe2 (2026-11-05):
the private record gateway config, not the site-only preimage this change
assumed. The gateway bootstrap had been applied to the host at some point
after all. The current `Caddyfile` differs from it only by the three header
lines and a comment, so it is the right config for that host. Installing the
site-only preimage there would have removed the gateway.

The installer now takes the successor's bytes as a fourth argument, and each
superseded hash names which reviewed config replaces it: `SUPERSEDED` (the
2026-10-27 site-only bytes) gets the preimage, `SUPERSEDED_BY_SUCCESSOR` (the
2026-11-05 gateway Caddyfile) gets the current `Caddyfile`. The 2026-11-05
bytes are kept as `tests/fixtures/ca-origin/gateway-caddyfile-2026-11-05.Caddyfile`,
and the law test proves that host gets the successor byte for byte, after
`caddy validate` and before the reload, and is left untouched when the
successor bytes do not arrive as reviewed. Anyone who edits
`infra/ca-origin/Caddyfile` adds its outgoing hash to `SUPERSEDED_BY_SUCCESSOR`
in the same commit.
