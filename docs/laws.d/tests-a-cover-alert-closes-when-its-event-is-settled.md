# tests/a-cover-alert-closes-when-its-event-is-settled.law.test.ts

Every per-event guarantee warning `HorseOverlayGuard` raises is in both CLASS 5B predicates of `fn_resolve_settled_financial_alerts` (migration 20270101020930), so it closes once its event is CANCELLED, or COMPLETED with a terminal receipt and a zero escrow. `Tournament.guarantee_closed_with_house_money` is the named exception. No later full redefinition may drop one. Alert 466824, the first `overlay_cover_short` ever raised, stayed open after its event was paid.
