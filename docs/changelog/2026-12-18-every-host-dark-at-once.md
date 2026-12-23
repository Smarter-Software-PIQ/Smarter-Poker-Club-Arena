# 2026-12-18: Every host dark at once, and reading the road live

- `docs/runbooks/engine-down.md` gains the "Every Host Dark At Once" section: how to recognise a suspended hosting account in one read, what not to touch, and what ends it. The text is the Lightning table-kick lane's, from #13686, with its alert names changed to the two that went live in #13700.
- The read-only monitoring job also prints `smarter_poker_monitoring_host_dns_ok` and the state of the three alerts this outage touched.
