# 2026-12-24: the cashier check reads the rule, not its spacing

After `20261224141921` was installed, the live cashier check failed after every
publish. The promo exit rule it looks for was still there, written with spaces.

The check now compares that function without whitespace. This also closes the
other side: a spaced copy of the list it refuses would have passed before.

It was not caught before merge because the law that makes a migration name itself
in the contract only knew functions pinned by hash. It now also knows the ones
pinned by their text.

Evidence: `docs/production-alerts/evidence/cashier-exit-pin-ignores-spacing/`.
