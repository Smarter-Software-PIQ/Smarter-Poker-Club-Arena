# tests/the-free-week-pays-the-daily-double.law.test.ts

The free first week includes the VIP double on daily rewards and a pass does not. `smarter_private.daily_v1_is_vip` (what is shown, and the activity cap) asks `public.fn_vip_entitlement`, and `public.award_diamonds_v2` pays by that same answer. Fails when either decides VIP for itself again, which would show one amount and pay another.
