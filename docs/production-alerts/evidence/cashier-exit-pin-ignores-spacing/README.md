# cashier-exit-pin-ignores-spacing (alert 371597, Post-Deploy E2E)

Read 2026-12-24, 20:18Z to 20:25Z.

- The step "Certify the live cashier database contract" passed at about 18:10Z
  (run 51634004311). From 19:51:36Z it was refused three times in half an hour
  with `promo play-through exit lock guard drift` (Supabase postgres log).
- Between the two, #14261 merged at 19:10Z with migration `20261224141921`,
  which rewrote `fn_ca_promo_play_through_on_exit`.
- **The protection is intact.** Locked promo chips may go back only on a reversal,
  or on a bank claim to the player's own club. Both promo triggers are enabled.
- The check wants the exact text `NEW.to_entity_id=NEW.club_id`. The new version
  writes `NEW.to_entity_id = NEW.club_id`.

Read on production with whitespace removed: the required text is found (position
3080), the refused list is absent (0), both triggers are on (2), and the last
check in the file, the covering index, passes. The whole contract was not run.

Law `a-migration-that-changes-a-cashier-pin-names-itself-in-the-contract`: with
the old contract it now fails and names `20261224141921`; with the new one it passes.
