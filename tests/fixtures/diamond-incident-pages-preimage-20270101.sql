CREATE OR REPLACE FUNCTION public.fn_ca_diamond_incident_pages()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_episode bigint;
  v_found   text;
  v_state   text;
  v_msg     text;
BEGIN
  /* A CRITICAL DIAMOND ROW REACHES A PHONE (2026-09-29, Diamond Phase 10).
     Fired only for a critical row (the trigger's WHEN clause), after the row
     is written and inside the writer's own transaction, so a writer that
     rolls back takes its page with it.

     One drift incident per rule and episode, filed through the estate's own
     door, so the recipient registry, the notify ledger, the escalation tick
     and the push carry it exactly as they carry a chip finding. The key is
     diamond-rule:<rule>:<episode>. While the rule's incident is open, every
     new critical row of the rule has the same key and folds into it
     (occurrences, last_seen_at, a recurred event), so a condition the health
     watch re-files every hour pages once. The episode is one more than the
     rule's incidents already closed: after a person closes it, or the
     escalation tick ages it out, the next critical row is a new finding and
     pages again. A key stable for the life of the rule would page once in
     its life, because the notify ledger remembers every finding it has paged
     and never learns that one was closed. Two writers filing a rule's first
     row at once compute the same key and meet at the open-incident unique
     index, so they page once between them.

     The amount in doubt is the row's amount. The incident names no club,
     union, table or event, so it is a platform finding and the Midway scope
     keeps it. The row's own detail is nested in the metadata, never merged,
     for the same reason.

     Paging must never cost the row it pages for: every failure is recorded
     in ca_incident_file_failures and swallowed. */
  SELECT count(*) + 1 INTO v_episode
    FROM public.ca_drift_incidents d
   WHERE d.source = 'ca_diamond_incidents'
     AND d.status = 'resolved'
     AND d.metadata->>'rule' = NEW.rule;

  v_found := COALESCE(
    (SELECT string_agg(COALESCE(a->>'area', '?') || ': ' || COALESCE(a->>'detail', a::text), '; ')
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.detail->'detail') = 'array'
                                      THEN NEW.detail->'detail' ELSE '[]'::jsonb END) a),
    NULLIF(NEW.detail->>'note', ''),
    NULLIF(NEW.detail::text, '{}'),
    'no detail recorded');

  PERFORM public.fn_ca_raise_drift_incident(
    p_source          => 'ca_diamond_incidents',
    p_classification  => 'unknown',
    p_severity        => NEW.severity,
    p_dedupe_key      => 'diamond-rule:' || NEW.rule || ':' || v_episode::text,
    p_discrepancy     => NEW.amount,
    p_layer           => 'ledger',
    p_entity_type     => 'ca_diamond_incidents',
    p_suspected_cause => left('Diamond rule ' || NEW.rule || ' ('
                              || COALESCE(NEW.writer, 'unknown writer') || '): ' || v_found, 300),
    p_metadata        => jsonb_build_object(
                           'asset', 'diamonds',
                           'rule', NEW.rule,
                           'diamond_incident_id', NEW.id,
                           'writer', NEW.writer,
                           'user_id', NEW.user_id,
                           'occurred_at', NEW.occurred_at,
                           'detail', NEW.detail));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  BEGIN
    INSERT INTO public.ca_incident_file_failures
      (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
    VALUES ('ca_diamond_incidents', 'diamond-rule:' || COALESCE(NEW.rule, '?'), 'unknown',
            NEW.severity, NEW.amount, v_state,
            'a critical Diamond incident (ca_diamond_incidents ' || NEW.id || ') was not paged: ' || v_msg);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RAISE WARNING 'fn_ca_diamond_incident_pages(%) failed: %', NEW.rule, v_msg;
  RETURN NULL;
END $function$;
