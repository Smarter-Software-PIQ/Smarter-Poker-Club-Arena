# tests/money-tripwire-category-registry-and-horse-velocity.law.test.ts

2026-12-24: Guards migration `20261224035139` — `platform_outflow` excludes categories via `smarter_private.ca_money_tripwire_excluded_categories` (seeded with `horse_funding`), persists top-5 `top_categories` plus `top_category`/`top_category_total` in evidence JSONB, monitors `horse_funding_velocity` as alert-only (`MoneyTripwireHorseFundingVelocity`, never opening the emergency freeze), and preserves transient SQLSTATE propagation and service-only privileges.
