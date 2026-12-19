# 2026-12-02 - An Awarded Custom Avatar Is Saved To Its Player

Owner order, December 2, 2026 9:32 PM Chicago: put Twin2983 and Danimal back on
their custom avatars, and "when a player is awarded a custom avatar, it should
auto save as their Custom Avatar that they can always change back into."

## What Was Wrong

The gallery lists a player's saved custom art from `avatar_unlocks`
(`unlock_method = 'operator_upload'`, `avatar_id = 'custom-art:' || path`). The
November 8 migration saved the awards that existed that day. The November 11
batch (Twin2983, Farmboy13, RoughRyder, ChiToWnBaLLn, Whytegold502, Bud33,
Butter) was written only to `profiles.arena_avatar_url`, so the moment one of
those players picked a library avatar, nothing pointed at her own art any more.

## What Changed

- Migration `20261203035225_an_awarded_custom_avatar_is_saved_to_its_player`:
  trigger `zz_ca_awarded_avatar_is_saved` on `profiles`. Whenever an operator or
  the service role puts published custom art on a profile, the ownership row is
  written in the same transaction. A browser edit never mints ownership. It
  installs in the daily 4:00 AM Chicago window (`@locks: public.profiles`).
- The same migration backfills the November 11 awards and every award a
  profile is wearing today (idempotent).
- Law test `tests/an-awarded-custom-avatar-is-saved-to-its-player.law.test.ts`
  pins the trigger, the service-context gate and the row shape against what
  `AvatarService` reads back.

## Done By Hand On Production (data only, owner request, about 9:40 PM Chicago)

- Twin2983 `arena_avatar_url` set back to
  `https://smarter.poker/avatars/table/custom_twin2983_532ff2c9e09d@2x.webp`.
- Danimal `arena_avatar_url` set back to his owner upload
  `custom-avatars/avatars/free/owner_9b027798-..._21af78a2412fbbfa.png`.
- `user_avatars.custom_image_url` mirrored for both.
- Eight missing `avatar_unlocks` rows inserted (the November 11 batch plus any
  profile wearing custom art with no row); 31 operator rows in total after.

No client or engine change: the gallery already shows saved art as
"Custom Avatar".
