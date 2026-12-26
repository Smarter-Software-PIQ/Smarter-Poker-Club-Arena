-- 20261226024620_a_kept_notice_can_still_be_cleared_from_the_list.sql
-- IRREVERSIBLE: no
--
-- A KEPT NOTICE CAN STILL BE CLEARED (2026-12-25).
--
-- An accounting notice is the proof that an invoice was delivered:
-- accounting_invoice_deliveries.notification_id points at it, and the checks
-- compare its title, text and data with the invoice. dismiss_personal_notifications
-- (World Hub 20261220205400) deletes the rows a player clears, in one statement
-- of up to 100. One accounting notice among them raised a foreign key violation,
-- so Delete failed on it for good and Clear All failed for everybody who has
-- one: 34 people hold such a notice, and 12 tries failed at 17:16 Chicago today.
--
-- The notice must stay and must not change, so it is not marked: a row in
-- notification_dismissals hides it from its owner's own reads, by policy, on
-- every screen. Any later record that keeps a notice is covered the same way,
-- because the function asks the foreign keys, not a list of types.
--
-- sms_otp_send_log refused 'voip_blocked', the outcome the phone check writes
-- when it turns an internet number away, so those refusals were never counted
-- (6 on 2026-12-25). The list now holds it.
--
-- ROLLBACK: restore the earlier body, drop the policy, then the table; put the
-- three-word check back.
--
-- @replaces-md5: public.dismiss_personal_notifications(uuid[])=1d97eee7e5eac0fc0fe8b9b432255a80
-- @live-proof: SELECT md5(pg_get_functiondef('public.dismiss_personal_notifications(uuid[])'::regprocedure)) = 'b35386867225051401d7324e0101fd01'
-- @live-proof: SELECT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.notifications'::regclass AND polname = 'a_dismissed_notice_is_not_listed' AND NOT polpermissive)
-- @live-proof: SELECT position('voip_blocked' in pg_get_constraintdef(oid)) > 0 FROM pg_constraint WHERE conname = 'sms_otp_send_log_outcome_check'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$ BEGIN
  IF md5(pg_get_functiondef('public.dismiss_personal_notifications(uuid[])'::regprocedure))
     IS DISTINCT FROM '1d97eee7e5eac0fc0fe8b9b432255a80' THEN
    RAISE EXCEPTION 'dismiss_personal_notifications changed since this was written, re-read first';
  END IF;
END $pre$;

CREATE TABLE public.notification_dismissals (
  notification_id uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);
COMMENT ON TABLE public.notification_dismissals IS
  'Notices a player cleared that another record still needs. The notice is kept; its owner no longer sees it.';
ALTER TABLE public.notification_dismissals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notification_dismissals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.notification_dismissals TO authenticated;
GRANT SELECT ON TABLE public.notification_dismissals TO service_role;
CREATE POLICY own_dismissals_read ON public.notification_dismissals
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY own_dismissals_add ON public.notification_dismissals
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY a_dismissed_notice_is_not_listed ON public.notifications
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (NOT EXISTS (SELECT 1 FROM public.notification_dismissals d
                      WHERE d.notification_id = notifications.id
                        AND d.user_id = notifications.user_id));

CREATE OR REPLACE FUNCTION public.dismiss_personal_notifications(p_ids uuid[])
 RETURNS TABLE(id uuid)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_me uuid := (select auth.uid());
  v_ids uuid[];
  v_id uuid;
  v_gone uuid[] := '{}'::uuid[];
begin
  if coalesce(cardinality(p_ids), 0) not between 1 and 100 then
    raise exception 'Expected 1 to 100 notification ids' using errcode = '22023';
  end if;
  return query
    update public.notifications as n
       set data = coalesce(n.data, '{}'::jsonb) || '{"join_dismissed":true}'::jsonb,
           read = true, is_read = true
     where n.id = any(p_ids) and n.user_id = v_me
       and (n.type = 'member_joined' or (n.type = 'club_invite_joined'
            and (n.data->>'join_delivery' = 'true' or n.data->>'membership_status' in ('active','approved'))))
     returning n.id;

  select array_agg(n.id) into v_ids
    from public.notifications as n
   where n.id = any(p_ids) and n.user_id = v_me
     and (n.type = 'member_joined' or (n.type = 'club_invite_joined'
          and (n.data->>'join_delivery' = 'true' or n.data->>'membership_status' in ('active','approved')))) is not true;
  if v_ids is null then return; end if;

  begin
    with d as (delete from public.notifications as n
                where n.id = any(v_ids) and n.user_id = v_me returning n.id)
    select coalesce(array_agg(d.id), '{}'::uuid[]) into v_gone from d;
  exception when foreign_key_violation then
    -- Another record keeps one of these rows (an invoice's proof of delivery).
    -- That row stays, exactly as it was sent, and leaves the player's list;
    -- the rest are deleted.
    v_gone := '{}'::uuid[];
    foreach v_id in array v_ids loop
      begin
        delete from public.notifications as n where n.id = v_id and n.user_id = v_me;
        if found then v_gone := v_gone || v_id; end if;
      exception when foreign_key_violation then
        update public.notifications as n set read = true, is_read = true
         where n.id = v_id and n.user_id = v_me;
        insert into public.notification_dismissals (notification_id, user_id)
        values (v_id, v_me) on conflict do nothing;
        v_gone := v_gone || v_id;
      end;
    end loop;
  end;
  return query select unnest(v_gone);
end;
$function$;

ALTER TABLE public.sms_otp_send_log DROP CONSTRAINT sms_otp_send_log_outcome_check;
ALTER TABLE public.sms_otp_send_log ADD CONSTRAINT sms_otp_send_log_outcome_check
  CHECK (outcome = ANY (ARRAY['sent'::text, 'failed'::text, 'rate_limited'::text, 'voip_blocked'::text])) NOT VALID;
ALTER TABLE public.sms_otp_send_log VALIDATE CONSTRAINT sms_otp_send_log_outcome_check;

DO $post$ BEGIN
  IF md5(pg_get_functiondef('public.dismiss_personal_notifications(uuid[])'::regprocedure))
     IS DISTINCT FROM 'b35386867225051401d7324e0101fd01' THEN
    RAISE EXCEPTION 'post-apply failed: unexpected body for dismiss_personal_notifications';
  END IF;
  IF has_function_privilege('anon', 'public.dismiss_personal_notifications(uuid[])', 'execute')
     OR NOT has_function_privilege('authenticated', 'public.dismiss_personal_notifications(uuid[])', 'execute') THEN
    RAISE EXCEPTION 'post-apply failed: access changed for dismiss_personal_notifications';
  END IF;
END $post$;

COMMIT;
