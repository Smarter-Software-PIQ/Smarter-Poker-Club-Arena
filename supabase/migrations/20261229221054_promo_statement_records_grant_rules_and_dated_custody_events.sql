-- 20261229221054 reserved by scripts/new-migration.mjs.
-- Closing a grant writes zero to remaining, losing the previous balance. Keep a private,
-- transaction-local statement line on each change. Do not invent history before installation.
-- @live-proof: to_regprocedure('public.fn_ca_promo_statement(uuid,uuid,text,timestamptz,integer)') IS NOT NULL AND (SELECT count(*)=3 FROM pg_trigger WHERE tgfoid IN ('smarter_private.record_promo_statement_change()'::regprocedure,'smarter_private.record_promo_winnings_review()'::regprocedure) AND tgenabled='O')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE smarter_private.promo_statement_changes (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grant_id uuid NOT NULL,
  event_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  kind text NOT NULL CHECK (kind IN ('grant','principal','principal_override','winnings_override')),
  before_chips numeric,
  after_chips numeric NOT NULL,
  expires_at timestamptz,
  rules jsonb
);
CREATE INDEX promo_statement_changes_grant_time ON smarter_private.promo_statement_changes(grant_id,event_at DESC,seq DESC);
ALTER TABLE smarter_private.promo_statement_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.promo_statement_changes FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.record_promo_winnings_review()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
BEGIN
    INSERT INTO smarter_private.promo_statement_changes(grant_id,kind,before_chips,after_chips)
      SELECT NEW.grant_id,'winnings_override',coalesce(sum(c.amount),0),0
      FROM public.ca_promo_profit_custody c WHERE c.grant_id=NEW.grant_id;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.record_promo_winnings_review() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.record_promo_statement_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO smarter_private.promo_statement_changes(grant_id,kind,after_chips,expires_at,rules)
      VALUES(NEW.id,'grant',NEW.remaining,NEW.expires_at,public.fn_ca_promo_rules());
  ELSE
    INSERT INTO smarter_private.promo_statement_changes(grant_id,kind,before_chips,after_chips,expires_at)
      -- A partial spend and override may share a transaction timestamp. Only this
      -- transition releases the balance. Never match an earlier spend by timestamp.
      VALUES(NEW.id,CASE WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='override'
                         THEN 'principal_override' ELSE 'principal' END,
             OLD.remaining,NEW.remaining,NEW.expires_at);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.record_promo_statement_change() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER promo_statement_granted AFTER INSERT ON public.ca_promo_play_through_grants
  FOR EACH ROW EXECUTE FUNCTION smarter_private.record_promo_statement_change();
CREATE TRIGGER promo_statement_changed AFTER UPDATE OF remaining,closed_at,expires_at ON public.ca_promo_play_through_grants
  FOR EACH ROW WHEN (OLD.remaining IS DISTINCT FROM NEW.remaining OR OLD.closed_at IS DISTINCT FROM NEW.closed_at OR OLD.expires_at IS DISTINCT FROM NEW.expires_at)
  EXECUTE FUNCTION smarter_private.record_promo_statement_change();
CREATE TRIGGER promo_statement_review AFTER INSERT ON public.ca_promo_profit_overrides
  FOR EACH ROW EXECUTE FUNCTION smarter_private.record_promo_winnings_review();

CREATE FUNCTION public.fn_ca_promo_statement(p_club_id uuid,p_user_id uuid,p_section text,p_as_of timestamptz DEFAULT NULL,p_page integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  viewer uuid := auth.uid();
  staff boolean;
  cutoff timestamptz := coalesce(p_as_of,statement_timestamp());
  fee_start timestamptz;
  first_grant timestamptz;
  result jsonb;
BEGIN
  IF cutoff<'2000-01-01 00:00:00+00'::timestamptz OR viewer IS NULL OR p_club_id IS NULL OR p_user_id IS NULL OR
     public.fn_caller_session_is_live() IS NOT TRUE OR
     coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-ca-promo-request','') <> 'explicit' OR
     EXISTS (SELECT 1 FROM (VALUES (viewer),(p_user_id)) required_member(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.club_members m JOIN public.profiles p ON p.id=m.user_id
          WHERE m.club_id=p_club_id AND m.user_id=required_member.id AND coalesce(m.is_active,true)
           AND p.status IS DISTINCT FROM 'deleted' AND coalesce(m.status,'approved') IN ('active','approved'))) THEN
    RETURN jsonb_build_object('success',false);
  END IF;
  staff := EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=viewer
                   AND coalesce(m.status,'approved') IN ('active','approved') AND m.role IN ('owner','co_owner','admin') AND coalesce(m.is_active,true));
  IF (viewer<>p_user_id AND coalesce(public.ca_club_roster_access(p_club_id,p_user_id),'') NOT IN ('staff','downline'))
     OR (p_section='audit' AND NOT staff)
     OR (p_section='withdrawals' AND viewer<>p_user_id AND NOT staff)
     OR p_section IS NULL OR p_section NOT IN ('grants','activity','fees','withdrawals','audit')
     OR NOT isfinite(cutoff) OR cutoff>statement_timestamp() OR p_page IS NULL OR p_page NOT BETWEEN 0 AND 100000 THEN
    RETURN jsonb_build_object('success',false);
  END IF;

  SELECT min(g.granted_at) INTO first_grant FROM public.ca_promo_play_through_grants g
   WHERE g.club_id=p_club_id AND g.user_id=p_user_id AND g.granted_at<=cutoff;
  fee_start := cutoff - interval '744 hours';
  WITH grants AS MATERIALIZED (
    SELECT g.* FROM public.ca_promo_play_through_grants g
     WHERE g.club_id=p_club_id AND g.user_id=p_user_id AND g.granted_at<=cutoff
       AND p_section IN ('grants','activity','audit')
  ), changes AS MATERIALIZED (
    SELECT x.* FROM grants g JOIN smarter_private.promo_statement_changes x ON x.grant_id=g.id
     WHERE x.event_at<=cutoff
  ), fees AS MATERIALIZED (
    -- The existing playthrough reader owns qualification, refunds and reversals.
    -- Never join its rows directly to simultaneous receipts and multiply credit.
    SELECT e.earned_at, sum(e.fee_credit) credit
      FROM public.fn_ca_promo_fee_events(p_club_id,p_user_id,greatest(first_grant,fee_start),cutoff) e
     WHERE p_section='fees' AND first_grant IS NOT NULL
     GROUP BY e.earned_at
  ), sources AS (
    SELECT coalesce(h.accepted_at,CASE WHEN isfinite(o.committed_at) THEN o.committed_at END,r.created_at) at_time,
           r.hand_id ref,NULL::uuid tournament,'cash_rake' label,r.rake_amount gross, NULL::text exclusion
      FROM public.rake_attributions r
      LEFT JOIN public.ca_promo_cash_hand_clocks h ON h.hand_id=r.hand_id
      LEFT JOIN public.hand_atomic_commits o ON o.hand_id=r.hand_id AND h.hand_id IS NULL
     WHERE p_section='fees' AND r.player_id=p_user_id AND r.club_id=p_club_id
       AND r.created_at>=fee_start-interval '1 day' AND r.rake_amount<>0
    UNION ALL
    SELECT c.earned_at,c.charge_ledger_id,e.tournament_id,e.charge_category,c.gross_fee,
           CASE WHEN EXISTS (SELECT 1 FROM public.tournament_cancellation_receipts z WHERE z.tournament_id=t.id)
                THEN 'cancelled'
                WHEN EXISTS (SELECT 1 FROM public.tournament_unregistration_receipts z WHERE z.registration_id=e.registration_id
                  AND z.user_id=p_user_id AND e.id=ANY(z.entitlement_ids)) THEN 'unregistered'
                WHEN t.started_at IS NULL OR t.started_at>cutoff THEN 'not_started' END
      FROM public.ca_promo_event_fee_consumption_receipts c
      JOIN public.tournament_refund_entitlements e ON e.id=c.entitlement_id AND e.user_id=c.player_id AND e.source_ledger_id=c.charge_ledger_id
      JOIN public.tournaments t ON t.id=e.tournament_id
     WHERE p_section='fees' AND c.player_id=p_user_id AND c.club_id=p_club_id AND c.earned_at>=fee_start AND c.earned_at<cutoff
    UNION ALL
    SELECT s.charged_at,s.source_charge_ledger_id,s.tournament_id,coalesce(e.charge_category,'entry'),s.rake_credit,
           CASE WHEN EXISTS (SELECT 1 FROM public.tournament_cancellation_receipts z WHERE z.tournament_id=t.id)
                THEN 'cancelled'
                WHEN EXISTS (SELECT 1 FROM public.tournament_unregistration_receipts z WHERE z.registration_id=e.registration_id
                  AND z.user_id=p_user_id AND e.id=ANY(z.entitlement_ids)) THEN 'unregistered'
                WHEN t.started_at IS NULL OR t.started_at>cutoff THEN 'not_started' END
      FROM public.accounting_tournament_fee_sources s
      JOIN public.tournaments t ON t.id=s.tournament_id
      LEFT JOIN public.tournament_refund_entitlements e ON e.id=s.source_entitlement_id AND e.user_id=s.player_id
     WHERE p_section='fees' AND s.player_id=p_user_id AND s.club_id=p_club_id AND s.charged_at>=fee_start AND s.charged_at<cutoff
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts c WHERE c.charge_ledger_id=s.source_charge_ledger_id)
  ), grouped AS (
    SELECT at_time,string_agg(DISTINCT label,', ' ORDER BY label) label,sum(gross) gross,
      CASE WHEN count(*)=1 THEN min(tournament::text) END tournament,string_agg(ref::text,', ' ORDER BY ref) refs,CASE WHEN count(exclusion)=count(*) AND min(exclusion)=max(exclusion) THEN min(exclusion) END exclusion
    FROM sources WHERE at_time>=fee_start AND at_time<cutoff GROUP BY at_time
  ), entries AS (
    SELECT g.granted_at ts, g.id::text key, jsonb_build_object(
      'kind',g.source_kind,'amount',g.amount,'multiplier',g.multiplier,'target',g.fee_target,
      'issuer',coalesce(CASE WHEN l.performed_by IS NOT NULL THEN public.fn_notify_display_name(l.performed_by) END,g.funded_from_type),
      'ref',g.id,'rules',issued.rules,'version',CASE WHEN issued.rules IS NOT NULL THEN md5(issued.rules::text) END,
      'remaining',CASE WHEN g.closed_at<=cutoff THEN 0 WHEN p_as_of IS NULL THEN g.remaining ELSE x.after_chips END,
      'expiry',CASE WHEN p_as_of IS NULL THEN g.expires_at ELSE x.expires_at END,
      'state',CASE WHEN g.closed_at<=cutoff THEN g.close_reason ELSE 'open' END) body
    FROM grants g
    LEFT JOIN public.chip_ledger l ON l.id=g.source_ledger_id AND l.club_id=g.club_id
    LEFT JOIN changes issued ON issued.grant_id=g.id AND issued.kind='grant'
    LEFT JOIN LATERAL (SELECT c.after_chips,c.expires_at FROM changes c WHERE c.grant_id=g.id AND c.kind<>'winnings_override'
      ORDER BY c.event_at DESC,c.seq DESC LIMIT 1) x ON true
    WHERE p_section='grants'
    UNION ALL
    SELECT c.event_at,c.seq::text,jsonb_build_object('kind',c.kind,'ref',g.id,'before',c.before_chips,'remaining',c.after_chips,
      'state',CASE WHEN c.kind IN ('winnings_override','principal_override') THEN 'override' WHEN g.closed_at<=c.event_at AND g.close_reason<>'override' THEN g.close_reason ELSE 'open' END)
      FROM changes c JOIN grants g ON g.id=c.grant_id WHERE p_section='activity'
    UNION ALL
    SELECT r.created_at,r.id::text,jsonb_build_object('kind','return','state',r.reason,'ref',g.id,'amount',r.amount)
      FROM grants g JOIN public.ca_promo_principal_return_receipts r ON r.grant_id=g.id
      WHERE p_section='activity' AND r.created_at<=cutoff
    UNION ALL
    SELECT u.unlocked_at,g.id::text||u.step,jsonb_build_object('kind','unlocked','ref',g.id,'amount',u.chips,'spent',u.fees_spent,'state',u.step)
      FROM grants g JOIN public.ca_promo_unlock_receipts u ON u.grant_id=g.id
      WHERE p_section='activity' AND u.unlocked_at<=cutoff
    UNION ALL
    SELECT h.accepted_at,f.hand_id::text,jsonb_build_object('kind','cash_play','ref',f.hand_id,'amount',f.promo_contribution,'lost',f.principal_lost)
      FROM public.ca_promo_cash_hand_clocks h JOIN public.ca_promo_cash_hand_funding f ON f.hand_id=h.hand_id
      WHERE p_section='activity' AND f.user_id=p_user_id AND f.club_id=p_club_id AND h.accepted_at<=cutoff
       AND h.accepted_at>=greatest(first_grant,fee_start) AND f.promo_contribution>0
    UNION ALL
    SELECT l.recorded_at,l.candidate_id::text,jsonb_build_object('kind','tournament_loss','ref',l.hand_id,'tournament',l.tournament_id,'lost',l.principal)
      FROM public.ca_promo_event_entry_loss_receipts l WHERE p_section='activity' AND l.user_id=p_user_id
       AND l.club_id=p_club_id AND l.recorded_at<=cutoff AND l.recorded_at>=greatest(first_grant,fee_start)
    UNION ALL
    SELECT c.event_at,c.grant_id::text||c.kind,jsonb_build_object('kind',c.kind,'ref',c.grant_id,
      'actor',public.fn_notify_display_name(c.actor),'actor_id',c.actor,'reason',c.reason,'before',x.before_chips,'remaining',0)
    FROM (
      SELECT g.closed_at event_at,g.id grant_id,'principal_override' kind,g.closed_by actor,g.close_note reason
       FROM grants g WHERE g.close_reason='override' AND g.closed_at<=cutoff
      UNION ALL
      SELECT o.overridden_at,o.grant_id,'winnings_override',o.reviewed_by,o.reason FROM grants g
       JOIN public.ca_promo_profit_overrides o ON o.grant_id=g.id WHERE o.overridden_at<=cutoff
    ) c LEFT JOIN LATERAL (SELECT y.before_chips FROM changes y WHERE y.grant_id=c.grant_id AND y.kind=c.kind
       ORDER BY y.seq LIMIT 1) x ON true WHERE p_section='audit' AND staff
    UNION ALL
    SELECT coalesce(f.earned_at,s.at_time),coalesce(f.earned_at,s.at_time)::text,
       jsonb_build_object('kind',coalesce(s.label,'fee'),'amount',s.gross,'credit',coalesce(f.credit,0),'ref',s.refs,'tournament',s.tournament,
         'state',CASE WHEN first_grant IS NULL OR s.at_time<first_grant THEN 'before_first_grant'
          WHEN f.credit<0 THEN 'reversal' WHEN f.credit>0 AND f.credit<s.gross THEN 'partially_credited'
          WHEN f.credit>0 THEN 'qualifying' WHEN s.exclusion IS NOT NULL THEN s.exclusion ELSE 'reversed_or_refunded' END)
    FROM grouped s FULL JOIN fees f ON f.earned_at=s.at_time WHERE p_section='fees'
    UNION ALL
    SELECT r.completed_at,r.id::text,jsonb_build_object('kind','withdrawal','state','completed','amount',r.amount,'ref',r.id)
     FROM public.cashout_requests r WHERE p_section='withdrawals' AND r.club_id=p_club_id AND r.player_id=p_user_id
      AND r.status='completed' AND r.completed_at<=cutoff
  ), page AS (
    SELECT ts,key,body FROM entries ORDER BY ts DESC,key DESC LIMIT 51 OFFSET p_page*50
  )
  SELECT jsonb_build_object('success',true,'as_of',cutoff,'section',p_section,'page',p_page,
    'audit',staff,'withdrawals',staff OR viewer=p_user_id,'more',count(*)>50,
    'rows',coalesce(jsonb_agg(body||jsonb_build_object('at',ts) ORDER BY ts DESC,key DESC) FILTER (WHERE rn<=50),'[]'::jsonb))
  INTO result FROM (SELECT *,row_number() OVER (ORDER BY ts DESC,key DESC) rn FROM page) numbered;
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_statement(uuid,uuid,text,timestamptz,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_statement(uuid,uuid,text,timestamptz,integer) TO authenticated, service_role;
INSERT INTO public.ca_browser_definer_allowlist(proname,reason) VALUES ('fn_ca_promo_statement',
 'Explicit club member statement, self or roster scoped. Only active club staff receive private review details.')
ON CONFLICT (proname) DO UPDATE SET reason=EXCLUDED.reason;

-- @probe-for: public.fn_ca_promo_statement
DO $probe$
BEGIN
  IF public.fn_ca_promo_statement(NULL,NULL,'grants',NULL,0)->>'success' IS DISTINCT FROM 'false'
    OR (SELECT count(*) FROM pg_trigger WHERE tgfoid IN ('smarter_private.record_promo_statement_change()'::regprocedure,'smarter_private.record_promo_winnings_review()'::regprocedure) AND tgenabled='O')<>3 THEN
    RAISE EXCEPTION 'promo statement access or trigger proof failed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
