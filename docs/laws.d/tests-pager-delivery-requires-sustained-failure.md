# tests/pager-delivery-requires-sustained-failure.law.test.ts

PagerDeliveryFailing and CriticalEmailDeliveryFailing require sustained delivery failure (>= 2 failures in 15m and active failure inside a recent window strictly shorter than `for:`, with webhook and email `group_interval` strictly shorter than their recent windows) and execute their promtool regression suite in CI so a single transient blip never pages the owner after recovery (incident 0f8762c7, 2026-12-13).
