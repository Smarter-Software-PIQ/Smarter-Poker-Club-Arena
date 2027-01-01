# tests/the-owner-alert-route-keeps-his-clubs-only-rules.law.test.ts

Any migration that replaces the whole of `fn_ca_a_real_alert_reaches_the_owner()` keeps every "his clubs only" rule: game alerts, frozen tournaments and blocked settlements outside his clubs stop, and a slow hand alert names only his tables. The behaviour tests replay the files that installed each rule, so they pass even when a later file drops one.
