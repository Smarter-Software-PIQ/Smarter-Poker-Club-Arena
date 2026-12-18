# Domain Expiry Routing Keeps The Live Matcher

Before: PR #13572 folded the live `alertname="DomainRegistrationExpiresWithin30Days"` quiet route into one regex with the new 21-day alert. The deploy's routing guard reads exact matchers only, so it read the change as deleting a live route and refused the 7:10 PM CST monitoring deploy. The new domain and certificate alerts never reached the box.

After: the 30-day and 21-day domain notices each keep their own exact-match route to the null receiver, before the hourly critical email. Routing behaviour is unchanged, and the guard sees every live matcher still present.

Proven by `tests/a-production-domain-is-watched-before-it-lapses.law.test.ts`, which now requires both exact routes.
