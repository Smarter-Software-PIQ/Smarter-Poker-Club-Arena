# smarter.poker DNS hygiene, 2026-12-10 (security review lane W3-D)

Read-only. Records read from Vercel DNS (team `team_SVD8r7AOPH065G3usBxVvrBc`,
`get_records`, 30 records, 2026-12-10). **No DNS was changed.** Each change
below is for the coordinator to apply in Vercel DNS (dashboard or
`vercel dns`), one at a time, reading the zone back after each.

## 1. Dangling `social.smarter.poker` (subdomain takeover risk) - REMOVE

| id                             | name     | type | value                          | created    |
| ------------------------------ | -------- | ---- | ------------------------------ | ---------- |
| `rec_dfb004ab73908e7714c58cbc` | `social` | A    | `165.227.14.95` (DigitalOcean) | 2026-01-12 |

- No code in World Hub, Club Arena or Commander references `social.smarter.poker`
  or `165.227.14.95` (all three `origin/main` trees searched 2026-12-10). The
  only mention is an example `page_url` in World Hub
  `docs/CLUB_COMMANDER_ONBOARDING.md:174` (documentation, not a caller).
- Reachability could not be tested from this container: the agent proxy
  refuses both `http://165.227.14.95` and `https://social.smarter.poker`
  (`host_not_allowed`). The coordinator's earlier test found no answer.
- Risk: DigitalOcean reassigns released droplet / reserved IPs to other
  customers. Whoever receives 165.227.14.95 serves content on
  `social.smarter.poker`, a subdomain of our auth domain: phishing under our
  name, and a CAA-compliant Let's Encrypt certificate is issuable to them via
  HTTP-01 because `letsencrypt.org` is allowed at the apex.
- Action: delete `rec_dfb004ab73908e7714c58cbc`:
  `vercel dns rm rec_dfb004ab73908e7714c58cbc` (scope: the team above).
  After removal `social.smarter.poker` falls to the `*` ALIAS
  (`rec_5916caf8af87413a0fb5f3c8`, Vercel-managed), which Vercel answers with
  its own 404 unless a project in our team claims the name: safe.

Other leftovers, low risk, optional: `_acme-challenge.auth`
(`rec_cef2f1abdce55a7973c4eb56`) is a stale ACME token for the Supabase custom
domain; harmless, remove when convenient. `_twilio` and the apex Twilio TXT are
duplicates of one verification; keep one.

## 2. SPF (apex) - tighten to `-all`

Current: `rec_55f4175bf1f97835a48242c9` `v=spf1 include:spf.privateemail.com ~all`.

Mail with an `@smarter.poker` envelope sender comes only from Private Email.
Resend sends from `mail.`, `alerts.` and `send.` with their own return-path
records (`bounce.mail`, `send.alerts`, `send`), so they do not depend on the
apex SPF. Recommended value:

```
v=spf1 include:spf.privateemail.com -all
```

Do this after DMARC reports (section 3) have run for 1-2 weeks and show no
legitimate apex-envelope sender outside Private Email.

## 3. DMARC - add reporting, then move to reject

Current: `rec_f8842e662e74ac27a20d0c94` `_dmarc` =
`v=DMARC1; p=quarantine; adkim=r; aspf=r; pct=100` (no `rua`, so nobody sees
spoofing or a broken legitimate sender).

Step 1 (now):

```
v=DMARC1; p=quarantine; sp=quarantine; adkim=r; aspf=r; pct=100; rua=mailto:dmarc@smarter.poker; fo=1
```

`dmarc@smarter.poker` must exist as a mailbox or alias on Private Email (same
domain, so no external-destination authorization record is needed).

Step 2 (after 2-4 clean weeks of reports): `p=reject; sp=reject`.

## 4. DKIM - present, no change needed

| selector                   | covers                                    | id                             |
| -------------------------- | ----------------------------------------- | ------------------------------ |
| `default._domainkey`       | Private Email, apex (RSA-2048)            | `rec_9e05a6a0e12015cc37756d95` |
| `resend._domainkey`        | Resend, apex (RSA-1024)                   | `rec_c33aa1f51a41fd66c3217c8c` |
| `resend._domainkey.mail`   | Resend, `mail.smarter.poker` (RSA-1024)   | `rec_904c8b58881f3f78466a457d` |
| `resend._domainkey.alerts` | Resend, `alerts.smarter.poker` (RSA-1024) | `rec_a0dd3ec8507ab15fb4701c76` |

The Resend keys are 1024-bit (Resend's default). If Resend offers 2048-bit
regeneration for the domain, take it at the next key rotation.

Subdomains that send no mail should say so, so they cannot be spoofed under
relaxed alignment. With `sp=quarantine` (section 3) DMARC already covers them;
optionally add `v=spf1 -all` TXT on `engine`, `ca-static`, `auth`.

## 5. CAA - present (Vercel system records); add reporting

Current (system, created with the zone): `0 issue "letsencrypt.org"`,
`0 issue "sectigo.com"`, `0 issue "pki.goog"`. These are what Vercel's own
certificates need; `ca-static` and `engine` (Hetzner) use Let's Encrypt, which
is allowed. `auth.smarter.poker` is a CNAME to Supabase; confirm its
certificate issuer (`openssl s_client -connect auth.smarter.poker:443
-servername auth.smarter.poker | openssl x509 -noout -issuer`) is one of the
three before adding anything stricter.

Add:

```
0 issuewild "letsencrypt.org"
0 iodef "mailto:security@smarter.poker"
```

`issuewild` limits wildcard certificates to one CA (Vercel issues the
`*.smarter.poker` wildcard through Let's Encrypt; verify with the same
`openssl` check against any unclaimed subdomain before adding). `iodef` gives
CAs an address to report refused requests. Do not delete the system records.
