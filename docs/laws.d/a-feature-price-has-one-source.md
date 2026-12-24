# tests/a-feature-price-has-one-source.law.test.ts

A table feature has two prices in one `feature_pricing` row (with VIP past the allowance, and without VIP; owner-approved 2026-12-22): every function that charges reads `fn_feature_price`, and every screen prints `featureCost(feature, isVIP)`, never the member price alone.
