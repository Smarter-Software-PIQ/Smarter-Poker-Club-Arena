-- An awarded custom avatar is saved to its player the moment it is awarded.
-- 20261231092310_an_awarded_custom_avatar_is_kept_by_its_player.sql
-- Landed 2026-12-31 from #12591. It is still happening: one player awarded table
-- art since then holds no saved row, so changing portrait would lose the art.
-- @install-window: daily-maintenance
-- @locks: public.profiles
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.profiles'::regclass AND tgname='zz_ca_awarded_avatar_is_saved' AND tgenabled='O')
--
-- WHAT THIS CHANGES, AND WHY (owner order, December 2, 2026):
--
-- "When a player is awarded a custom avatar, it should auto save as their
-- Custom Avatar that they can always change back into."
--
-- The gallery already lists a player's saved custom art from avatar_unlocks
-- (unlock_method = 'operator_upload', avatar_id = 'custom-art:' || path). The
-- award itself never wrote that row: the November 8 migration saved the awards
-- that existed that day, and the November 11 batch was only ever written to
-- profiles.arena_avatar_url. A player from that batch who picked a library
-- avatar lost the only pointer to her own art (Twin2983, December 2).
--
-- From here on the award IS the save. Whenever an operator or the service role
-- puts published custom art on a profile, the ownership row is written in the
-- same transaction. A browser edit never mints ownership: a signed-in player
-- can only equip, and what a player equips is art they already hold.
--
-- The saved rows for the November 11 batch were restored by hand on December 2
-- at the owner's request; the idempotent backfill below records the same rows
-- here so a rebuilt database holds them too.
-- Profile trigger installation takes its existing daily DDL window.
BEGIN;
SET LOCAL lock_timeout='1s';

CREATE FUNCTION public.fn_ca_awarded_avatar_is_saved()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_path text;
BEGIN
  -- Only an award saves. A browser-controlled profile edit cannot make itself
  -- the owner of someone else's art.
  IF NEW.arena_avatar_url IS NULL OR NOT public.fn_is_service_context() THEN
    RETURN NEW;
  END IF;

  -- Published table art, with or without the site origin.
  v_path := substring(NEW.arena_avatar_url
    from '^(?:https://smarter\.poker)?(/avatars/table/custom_[a-z0-9_@.-]+\.(?:webp|png))$');
  -- Generated art in the custom-avatars bucket, only under the player's own key.
  IF v_path IS NULL THEN
    v_path := substring(NEW.arena_avatar_url
      from '/storage/v1/object/public/custom-avatars/(generated/' || NEW.id::text || '_[a-z0-9_]+\.png)$');
  END IF;
  IF v_path IS NULL THEN
    RETURN NEW;
  END IF;

  -- The profile write is authoritative; a save that cannot be written (a
  -- profile with no auth user) must never roll an appearance change back.
  BEGIN
    INSERT INTO public.avatar_unlocks (user_id, avatar_id, unlock_method)
    VALUES (NEW.id, 'custom-art:' || v_path, 'operator_upload')
    ON CONFLICT (user_id, avatar_id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Awarded avatar was not saved for %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_awarded_avatar_is_saved() FROM PUBLIC,anon,authenticated;

CREATE TRIGGER zz_ca_awarded_avatar_is_saved
  AFTER INSERT OR UPDATE OF arena_avatar_url ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_awarded_avatar_is_saved();

-- The November 11 awards, from the published assignment map.
INSERT INTO public.avatar_unlocks (user_id, avatar_id, unlock_method)
SELECT p.id, 'custom-art:' || art.asset_path, 'operator_upload'
FROM (VALUES
  ('2e8073d8-ada2-4576-a879-02b9532a858e'::uuid, '/avatars/table/custom_twin2983_532ff2c9e09d@2x.webp'),
  ('8b07f77b-d922-4f55-9e77-05146f78efeb'::uuid, '/avatars/table/custom_farmboy13_bc51f3d69429@2x.webp'),
  ('5582eb01-5879-4db5-8d30-53eae24c17fc'::uuid, '/avatars/table/custom_roughryder_7a75f38267b7@2x.webp'),
  ('a9299039-e557-4e3b-802a-3b790a179ea7'::uuid, '/avatars/table/custom_chitownballn_1d3410183e72@2x.webp'),
  ('e922e29a-c18e-4428-9b81-3f1c297fda67'::uuid, '/avatars/table/custom_whytegold502_9c94404b35df@2x.webp'),
  ('75404279-3f7f-4eb1-bedd-f4bb07373d4a'::uuid, '/avatars/table/custom_bud33_bc20109ec08f@2x.webp'),
  ('fa407ee1-5473-42ec-a9ac-a1eee50983fe'::uuid, '/avatars/table/custom_butter_1ea1bc1e847b@2x.webp')
) AS art(user_id, asset_path)
JOIN public.profiles AS p ON p.id = art.user_id
JOIN auth.users AS u ON u.id = art.user_id
ON CONFLICT (user_id, avatar_id) DO NOTHING;

-- Every award a profile is wearing today.
INSERT INTO public.avatar_unlocks (user_id, avatar_id, unlock_method)
SELECT p.id,
       'custom-art:' || regexp_replace(p.arena_avatar_url, '^https://smarter\.poker', ''),
       'operator_upload'
FROM public.profiles AS p
JOIN auth.users AS u ON u.id = p.id
WHERE p.arena_avatar_url ~ '^(https://smarter\.poker)?/avatars/table/custom_[a-z0-9_@.-]+\.(webp|png)$'
ON CONFLICT (user_id, avatar_id) DO NOTHING;

COMMIT;
