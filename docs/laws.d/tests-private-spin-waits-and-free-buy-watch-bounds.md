# tests/private-spin-waits-and-free-buy-watch-bounds.law.test.ts

`public.v_spin_unfilled_waits` preserves `security_invoker = true` and excludes active private friend-invite Spins (until their refund window is 20 minutes overdue) and parked floors via `public.fn_spin_private_or_parked_holds_fill`, and `public.fn_ca_free_buy_funding_watch` pushes `to_entity_id` / `from_entity_id` filters into `promo_send_legs` and `promo_rev_legs` so `chip_ledger` reads stay index-bounded.
