# tests/vip-money-integrity-transient-sqlstates-and-twin-trigger.law.test.ts

VIP settlement, promo award, and promo disbursement SQL functions lock `public.profiles` before downstream VIP/club locks, never swallow transient concurrency/cancellation SQLSTATEs (`40P01`, `40001`, `55P03`, `57014`) into `critical` `financial_alerts` or `disburse_refused`, and `b_operational_alert_resolved_twin_closes_firing` preserves `resolves_event_ids` / `:resolved` operational alert twin closure.
