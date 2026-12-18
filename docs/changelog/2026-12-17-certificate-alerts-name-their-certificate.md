# Certificate Alerts Name Their Certificate

Before: the certificate expiry series used a label called `host`. The engine-01 scrape target already sets `host="engine-01"`, so Prometheus renamed the certificate's label to `exported_host`, and every certificate alert would have said "The engine-01 certificate expires" instead of naming the certificate that is lapsing. Found reading the live series after the 7:31 PM CST monitoring deploy.

After: the collector writes the certificate's name as `cert_host`, and the three certificate alerts read `$labels.cert_host`. The reader that keeps the last known date accepts both names, so the first run after deploy keeps its history.

Proven by `tests/a-production-domain-is-watched-before-it-lapses.law.test.ts` (no expiry series carries a label the scrape target sets; no expiry alert reads one) and the promtool fixture, whose series now carry the target's own labels as they do live.
