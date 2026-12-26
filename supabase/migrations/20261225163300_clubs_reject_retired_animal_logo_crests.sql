-- 20261225163300_clubs_reject_retired_animal_logo_crests.sql
--
-- Schema-level hardening against retired animal club logo crests on public.clubs
-- (owner direction, 2026-12-24: no animals on any Poker Arena page).
--   1. BEFORE INSERT OR UPDATE trigger trg_clubs_reject_retired_animal_logo_crests
--      rejects any write to clubs.logo_url or clubs.avatar_url matching the six
--      retired animal crests (preset-09 wolf, preset-10 lion, preset-11 eagle,
--      preset-12 dragon, preset-14 phoenix, preset-15 chess knight / horse head),
--      across .webp/.png/.jpg/.jpeg extensions, optional query/hash, case-insensitive.
--   2. Safe, bounded one-time data correction clears any pre-existing retired
--      animal crest from clubs.logo_url / clubs.avatar_url and nulls
--      clubs.card_image_url on matched rows so baked club cards regenerate.
--
-- Runs in the daily 04:00 America/Chicago maintenance break because DROP/CREATE
-- TRIGGER on public.clubs takes table-level DDL locks.
--
-- @install-window: daily-maintenance
-- @locks: public.clubs
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.clubs'::regclass AND tgname = 'trg_clubs_reject_retired_animal_logo_crests' AND NOT tgisinternal AND tgenabled = 'O')
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.clubs WHERE (logo_url IS NOT NULL AND btrim(logo_url) ~* '(^|/)club-logos/preset-(0?9|1[0-2]|1[45])\.(webp|png|jpe?g)([?#].*)?$') OR (avatar_url IS NOT NULL AND btrim(avatar_url) ~* '(^|/)club-logos/preset-(0?9|1[0-2]|1[45])\.(webp|png|jpe?g)([?#].*)?$'))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_clubs_reject_retired_animal_logo_crests()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_retired_animal_crest constant text :=
    '(^|/)club-logos/preset-(0?9|1[0-2]|1[45])\.(webp|png|jpe?g)([?#].*)?$';
BEGIN
  IF NEW.logo_url IS NOT NULL AND btrim(NEW.logo_url) ~* c_retired_animal_crest THEN
    RAISE EXCEPTION 'retired animal club logo crest is not permitted in clubs.logo_url: %', NEW.logo_url
      USING ERRCODE = '23514';
  END IF;

  IF NEW.avatar_url IS NOT NULL AND btrim(NEW.avatar_url) ~* c_retired_animal_crest THEN
    RAISE EXCEPTION 'retired animal club logo crest is not permitted in clubs.avatar_url: %', NEW.avatar_url
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_clubs_reject_retired_animal_logo_crests()
  FROM PUBLIC, anon, authenticated;

-- Bounded one-time data correction: clear only rows carrying a retired animal
-- crest in logo_url or avatar_url, and clear card_image_url on those same rows
-- so baked club cards regenerate without the retired crest.
UPDATE public.clubs
   SET logo_url = CASE
         WHEN logo_url IS NOT NULL
              AND btrim(logo_url) ~* '(^|/)club-logos/preset-(0?9|1[0-2]|1[45])\.(webp|png|jpe?g)([?#].*)?$'
           THEN NULL
         ELSE logo_url
       END,
       avatar_url = CASE
         WHEN avatar_url IS NOT NULL
              AND btrim(avatar_url) ~* '(^|/)club-logos/preset-(0?9|1[0-2]|1[45])\.(webp|png|jpe?g)([?#].*)?$'
           THEN NULL
         ELSE avatar_url
       END,
       card_image_url = NULL
 WHERE (logo_url IS NOT NULL
        AND btrim(logo_url) ~* '(^|/)club-logos/preset-(0?9|1[0-2]|1[45])\.(webp|png|jpe?g)([?#].*)?$')
    OR (avatar_url IS NOT NULL
        AND btrim(avatar_url) ~* '(^|/)club-logos/preset-(0?9|1[0-2]|1[45])\.(webp|png|jpe?g)([?#].*)?$');

DROP TRIGGER IF EXISTS trg_clubs_reject_retired_animal_logo_crests ON public.clubs;
CREATE TRIGGER trg_clubs_reject_retired_animal_logo_crests
  BEFORE INSERT OR UPDATE OF logo_url, avatar_url ON public.clubs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_clubs_reject_retired_animal_logo_crests();

COMMIT;
