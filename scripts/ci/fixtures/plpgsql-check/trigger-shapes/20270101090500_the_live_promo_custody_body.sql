-- Production's body, word for word (md5 of prosrc 5e45629215c702a1ba11d9d8ca7346ed,
-- 2027-01-01): both branches of its question are on one line,
-- and the checker names a line. Refused, with the reason and the remedy.
CREATE TABLE public.ca_promo_play_through_grants (id uuid, remaining numeric);
CREATE TABLE public.ca_promo_principal_custody (grant_id uuid, kind text, entity_id uuid, amount numeric);
CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_is_conserved()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE gid uuid;held numeric;owed numeric;
BEGIN
 IF TG_TABLE_NAME='ca_promo_play_through_grants' THEN gid:=NEW.id; ELSE gid:=NEW.grant_id; END IF;
 SELECT remaining INTO owed FROM public.ca_promo_play_through_grants WHERE id=gid;
 SELECT COALESCE(sum(amount),0) INTO held FROM public.ca_promo_principal_custody WHERE grant_id=gid;
 IF held IS DISTINCT FROM owed THEN RAISE EXCEPTION 'promo_principal_custody_not_conserved' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$
;
CREATE CONSTRAINT TRIGGER ca_promo_custody_conserved AFTER INSERT OR UPDATE ON public.ca_promo_principal_custody
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_custody_is_conserved();
CREATE CONSTRAINT TRIGGER ca_promo_grant_custody_conserved AFTER INSERT OR UPDATE ON public.ca_promo_play_through_grants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_custody_is_conserved();
