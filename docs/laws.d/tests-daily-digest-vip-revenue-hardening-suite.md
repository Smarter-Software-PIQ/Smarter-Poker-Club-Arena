# tests/daily-digest-vip-revenue-hardening-suite.law.test.ts

Guards that the daily digest VIP & revenue hardening migration persists exact cents on vip_paid_invoice_terms, excludes test accounts from VIP revenue via sp_real_humans, tracks Commander subscriptions, active VIP breakdown/MRR, upcoming 7d renewals, past-due/failed renewals, renewal reward fulfillment, $1-to-$20 cohort conversion, and weekly/monthly VIP rollups.
