-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_settings_history()'::regprocedure)) = '83d60941b952a88b993c59d3334c2cca'
-- @live-proof: EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.commander_home_groups'::regclass AND tgfoid='smarter_private.hg_settings_history()'::regprocedure AND tgenabled IN ('O','A'))
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.hg_settings_history()','EXECUTE') AND NOT has_function_privilege('anon','smarter_private.hg_settings_history()','EXECUTE')
-- Audit a single logical update once, in the same transaction. Public
-- listing, schedule, contact and location values never enter the history.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE FUNCTION smarter_private.hg_settings_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  changed text[] := ARRAY[]::text[];
  before_values jsonb := '{}'::jsonb;
  after_values jsonb := '{}'::jsonb;
  key text;
  previous jsonb := to_jsonb(OLD);
  current_row jsonb := to_jsonb(NEW);
BEGIN
  FOREACH key IN ARRAY ARRAY[
    'max_players','is_private','requires_approval','auto_generate_games',
    'timezone','default_game_type','default_stakes','typical_buyin_min','typical_buyin_max',
    'name','description','contact_phone','website_url','city','state',
    'typical_day','typical_time','frequency','auto_generate_weeks_ahead',
    'tagline','tags','settings','is_21_plus','is_charity','smoking_policy',
    'charity_beneficiary','cover_photo_url','profile_photo_url'
  ] LOOP
    IF previous->key IS DISTINCT FROM current_row->key THEN
      changed := array_append(changed,key);
      IF key IN ('max_players','is_private','requires_approval','auto_generate_games') THEN
        before_values := before_values || jsonb_build_object(key,previous->key);
        after_values := after_values || jsonb_build_object(key,current_row->key);
      END IF;
    END IF;
  END LOOP;
  IF cardinality(changed)>0 THEN
    INSERT INTO public.commander_home_audit_log(group_id,actor_id,target_type,target_id,action,metadata)
    VALUES(NEW.id,CASE WHEN auth.role()='authenticated' THEN auth.uid() END,
           'group',NEW.id,'group.settings_changed',
           jsonb_build_object('fields',changed,'before',before_values,'after',after_values));
  END IF;
  RETURN NULL;
END
$body$;

REVOKE ALL ON FUNCTION smarter_private.hg_settings_history() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER hg_settings_history
AFTER UPDATE OF max_players,is_private,requires_approval,auto_generate_games,
  timezone,default_game_type,default_stakes,typical_buyin_min,typical_buyin_max,
  name,description,contact_phone,website_url,city,state,typical_day,typical_time,
  frequency,auto_generate_weeks_ahead,tagline,tags,settings,is_21_plus,is_charity,
  smoking_policy,charity_beneficiary,cover_photo_url,profile_photo_url
ON public.commander_home_groups
FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_settings_history();

COMMIT;
