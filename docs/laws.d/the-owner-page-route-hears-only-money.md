# tests/the-owner-page-route-hears-only-money.law.test.ts

The owner page trigger on operational_alert_events (fn_ca_a_real_alert_reaches_the_owner) raises a personal notification and push only for the 'money' kind. Every other kind it classifies (dealing, restarts, releases, daily_window, migrations, cutover_readiness, hand_delay) stays in the alert store and is recorded as held in ca_owner_page_state, never sent to the owner (owner decision 2026-12-10 "NARROW", migration 20261211040738).
