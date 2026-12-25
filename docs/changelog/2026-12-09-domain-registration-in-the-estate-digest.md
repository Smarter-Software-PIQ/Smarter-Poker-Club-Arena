# 2026-12-09 - Domain registration evidence in the existing Estate Digest

The December 9 public TLS outage coincided with smarter.poker expiring and
returning parking nameservers while the engine's private health and leases
continued. The domain owner renewed it. The registrar's public record later
advanced to 2027-12-09. Account auto-renew and payment configuration are a
separate operational prerequisite; this report cannot inspect or repair them.

## Change

The existing Estate Digest now reads the public Namecheap registrar RDAP
record and Google and Cloudflare DNS-over-HTTPS NS responses for smarter.poker.
It reports the registrar expiration with 30 days of advance notice, exact
agreement with ns1.vercel-dns.com and ns2.vercel-dns.com, disagreement between
resolvers, and unknown or stale evidence. An attention summary precedes the
existing in-app excerpt; full source timestamps and DNS results follow the
normal digest sections. Healthy days preserve the existing summary order.

The module verifies the domain and Namecheap IANA registrar identity. It uses
the `registrar expiration` event rather than treating a registry `expiration`
extension as evidence that the account renewed. Missing or conflicting dates,
bad DNS status, empty or mistyped answers, truncated responses, changed NS
sets, and read failures cannot produce OK. Registration and last-changed event
dates do not determine HTTP freshness. Retrieval time, HTTP Date and HTTP Age
remain visible; HTTP evidence older than the daily reporting interval is stale,
and DNS response evidence must also remain within its returned TTL.

Each of the three unauthenticated reads has one five-second request/body
deadline and a 64 KiB response limit, with no retries or redirects. The section
does not change DNS, renew domains, read credentials, initiate a release, or
send a separate message. The existing daily 11:07 UTC workflow is unchanged.
Thirty days matches Namecheap's documented initial auto-renew attempt window;
it does not imply that auto-renew is enabled or that an attempt succeeded.

## Verification and limits

`tests/operations/domain-registration-readiness.test.mjs` exercises healthy,
approaching and passed expiration, the observed parking nameservers,
registrar/registry date separation, malformed and stale inputs, DNS conflicts,
request/body timeouts, response limits, and the actual digest and CI wiring.
The existing CI source-check job runs that named test file. Existing cutover,
digest-recipient and promo-digest tests remain applicable.

A finite read of the actual three public sources at 18:17 UTC on December 9
classified the current public record as OK: Namecheap reported registrar
expiration 2027-12-09T15:58:59Z and both DNS resolvers reported the intended NS
set. This is a point-in-time data/parser observation, not deployed workflow
proof, universal DNS convergence, account auto-renew verification, or evidence
that the later public TLS failures are fully explained.

References:

- [Namecheap auto-renew and payment requirements](https://www.namecheap.com/support/knowledgebase/article.aspx/10564/2207/can-i-set-up-automatic-billing-for-my-namecheap-services/)
- [Namecheap RDAP for smarter.poker](https://rdap.namecheap.com/domain/smarter.poker)
- [RDAP event structure](https://www.rfc-editor.org/rfc/rfc9083.html#section-4.5)
- [Google DNS JSON response contract](https://developers.google.com/speed/public-dns/docs/doh/json)
- [Cloudflare DNS JSON response contract](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/)

## Connected CI readers

Formatting the added CI step also wrapped two existing `needs` lists. Two
source readers incorrectly treated a single-line list as the prerequisite:
the server aggregate and the required TypeScript aggregate now read the YAML
dependency value. They continue to require the hosted server prerequisites
and the compile job respectively; workflow execution and admission are unchanged.

The historical runner-recovery fingerprint also treated the new domain check
as an unexplained step. Its normalizer now requires exactly one domain check,
its exact command and its exact position between the native-fixture and owner
booking checks before removing only that validated addition for comparison.
The existing historical hashes, commands, permissions and budgets are preserved.
Mutation cases reject deletion, duplication, movement, conditional skipping,
continued failures and altered commands. The three parent readers fail on the
actual domain workflow before this correction.
