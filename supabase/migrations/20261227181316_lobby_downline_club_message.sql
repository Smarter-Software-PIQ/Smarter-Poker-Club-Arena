-- The club message remains the default. Never copy private overrides into clubs.
-- @live-proof: (SELECT to_regprocedure('public.fn_get_downline_lobby_message(uuid)') IS NOT NULL AND to_regprocedure('public.fn_set_downline_lobby_message(uuid,text)') IS NOT NULL AND NOT has_table_privilege('authenticated','smarter_private.downline_lobby_messages','SELECT'))
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE smarter_private.downline_lobby_messages (
  club_id uuid NOT NULL,
  author_id uuid NOT NULL,
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 240),
  PRIMARY KEY (club_id, author_id)
);
ALTER TABLE smarter_private.downline_lobby_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.downline_lobby_messages FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_get_downline_lobby_message(p_club_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  editable boolean;
  chosen text;
BEGIN
  IF actor IS NULL THEN RETURN jsonb_build_object('ok',false); END IF;
  -- Same active membership edges and depth limit as fn_club_is_in_downline.
  WITH RECURSIVE chain AS (
    SELECT m.user_id,m.agent_id,m.role,0 AS depth,ARRAY[m.user_id] AS seen
    FROM public.club_members m
    WHERE m.club_id=p_club_id AND m.user_id=actor
      AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
    UNION ALL
    SELECT m.user_id,m.agent_id,m.role,c.depth+1,c.seen||m.user_id
    FROM chain c JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=c.agent_id
    WHERE c.depth<20 AND NOT m.user_id=ANY(c.seen)
      AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
  )
  SELECT bool_or(c.depth=0),
    (array_agg(d.message ORDER BY c.depth) FILTER (WHERE d.message IS NOT NULL))[1]
  INTO editable,chosen
  FROM chain c LEFT JOIN smarter_private.downline_lobby_messages d
    ON d.club_id=p_club_id AND d.author_id=c.user_id
  WHERE c.role IN ('agent','super_agent');
  RETURN jsonb_build_object('ok',true,'viewer',actor,'can_edit',coalesce(editable,false),'message',chosen);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_set_downline_lobby_message(p_club_id uuid,p_message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  clean text := nullif(btrim(regexp_replace(coalesce(p_message,''),'\s+',' ','g')),'');
BEGIN
  PERFORM 1 FROM public.club_members m
    WHERE m.club_id=p_club_id AND m.user_id=actor AND m.role IN ('agent','super_agent')
      AND public.fn_cashier_member_is_active(m.club_id,m.user_id) FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','not_authorized'); END IF;
  IF clean IS NULL THEN
    DELETE FROM smarter_private.downline_lobby_messages WHERE club_id=p_club_id AND author_id=actor;
  ELSE
    INSERT INTO smarter_private.downline_lobby_messages(club_id,author_id,message)
    VALUES(p_club_id,actor,left(clean,240))
    ON CONFLICT(club_id,author_id) DO UPDATE SET message=excluded.message;
  END IF;
  RETURN public.fn_get_downline_lobby_message(p_club_id);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_get_downline_lobby_message(uuid), public.fn_set_downline_lobby_message(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_get_downline_lobby_message(uuid), public.fn_set_downline_lobby_message(uuid,text) TO authenticated;

-- @probe-for: public.fn_get_downline_lobby_message
DO $probe$
DECLARE answer jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  answer := public.fn_get_downline_lobby_message(gen_random_uuid());
  IF answer->>'can_edit' IS DISTINCT FROM 'false' OR answer->>'message' IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected access outside club';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_downline_lobby_message
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  IF public.fn_set_downline_lobby_message(gen_random_uuid(),'probe')->>'reason'
      IS DISTINCT FROM 'not_authorized' THEN
    RAISE EXCEPTION 'Unexpected write outside club';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
