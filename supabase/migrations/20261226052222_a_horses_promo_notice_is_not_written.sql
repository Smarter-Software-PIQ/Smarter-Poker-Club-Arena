-- A HORSE'S PROMO NOTICE IS NOT WRITTEN, SO THE CHARGE THAT EARNED IT DOES NOT WAIT FOR IT.
--
-- Closing a promo that has paid its fees composes "The Fees On Your Free Chips Are Paid". Since 20261226023818
-- (merged 10:11 PM CST, December 25) those words ask fn_ca_is_promo_only_player, which adds up every chip the player
-- ever bought. For a person that reads 0.01 to 0.07 s. For a Horse it read 0.9 to 6.3 s from disk, and a Horse is
-- never sent the notice: the finished text was thrown away.
--
-- The promo closes inside whatever charge comes next. On the 100 Chip Mystery Bounty's add-on break that night, 12 of
-- 137 Horses had a promo to close. Each held the event's purchase line for 0.9 to 5.8 s; the break took 59 s to serve.
--
-- WHAT CHANGES. The words are composed only when there is a person to send them to. What a person reads, every
-- milestone row, every refusal and every return value are the same. A Horse still earns and closes its promo exactly
-- as a person does. No chips move.
--
-- @replaces-md5: public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)=8e5754c05aa1be0a5874ecd7e5fd49be
-- @live-proof: position('NOBODY_TO_TELL_20261226' in pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(p_grant uuid, p_milestone text, p_principal numeric, p_progress numeric, p_target numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;n uuid:=gen_random_uuid();title text;body text;v_from text:=NULLIF(current_setting('app.promo_campaign_title',true),'');
BEGIN
 -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
 -- Orphan grant history and AI Horse accounts preserve the accounting milestone
 -- without writing unread rows into public.notifications.
 IF NOT EXISTS(
   SELECT 1 FROM public.profiles p
    WHERE p.id=g.user_id
      AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false
 ) THEN n:=NULL; END IF;
 -- NOBODY_TO_TELL_20261226: with no one to send it to, the message is not written. Writing it asks what the
 -- player ever bought, which reads a Horse's whole chip history: 0.9 to 6.3 s, inside the charge that closed the promo.
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  -- A promo engine claim names its campaign here, so the player gets one notice
  -- for it: promo_campaign_pay sets the title for its own transfer and reads
  -- app.promo_campaign_told back to know that this one was sent.
  IF n IS NOT NULL THEN body:=smarter_private.promo_rule_words('received',g.club_id,g.user_id,ARRAY[g.id],v_from,p_principal,p_target); END IF;
 ELSIF p_milestone='unlocked' THEN
  IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
  title:='The Fees On Your Free Chips Are Paid';
  IF n IS NOT NULL THEN body:=smarter_private.promo_rule_words('unlocked',g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,NULL); END IF;
 ELSE
  IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
  -- Optional progress snapshots never wait across original money owners.
  -- A busy snapshot is observed by a later actual fee, without a repair task.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
  -- A jump to ninety gets one useful push, and a later refund cannot create
  -- an out-of-order fifty-percent message after the near-completion receipt.
  IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
  title:=CASE p_milestone WHEN 'near' THEN 'Almost There: Cash Out Your Free Chips' ELSE 'Halfway There: Cash Out Your Free Chips' END;
  -- p_target less p_progress is what the whole bill still lacks, whichever lot this is.
  IF n IS NOT NULL THEN body:=smarter_private.promo_rule_words(p_milestone,g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,GREATEST(p_target-p_progress,0)); END IF;
 END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
  jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
   'fee_progress',p_progress,'fee_target',p_target));
 IF p_milestone='received' AND v_from IS NOT NULL THEN PERFORM set_config('app.promo_campaign_told','1',true); END IF;
 RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid, text, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-exempt: public.fn_ca_promo_emit_notice writes real notices; tests/promo-notices-match-the-cashier.law.test.ts plays it
COMMIT;
