-- DRAFT FOR THE REHEARSAL DOOR ONLY. NEVER MERGE. It plants the December 26 fault on the schema-only copy.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
CREATE FUNCTION public.fn_ca_draft_reads_a_whole_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp' AS $function$
BEGIN
  PERFORM count(*) FROM public.chip_ledger l
    WHERE l.club_id = NEW.club_id AND l.from_entity_id = NEW.user_id AND l.description = 'never';
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_draft_reads_a_whole_history() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER zz_draft_reads_a_whole_history AFTER UPDATE OF add_on ON public.tournament_players
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_draft_reads_a_whole_history();
COMMIT;
