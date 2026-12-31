CREATE OR REPLACE FUNCTION public.fn_ca_retire_certification_club(p_club_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club     public.clubs%ROWTYPE;
  v_reason   text := COALESCE(NULLIF(btrim(p_reason), ''), 'cert-cleanup');
  v_retired  numeric := 0;
  v_members  integer := 0;
  v_bad      integer := 0;
  v_tx       integer := 0;
  v_ev       integer := 0;
  v_protected uuid[] := ARRAY[
    'a0000000-0000-0000-0000-000000000001'::uuid,  -- Club JAQK
    'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,  -- SHARK CLUB
    '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid,  -- Deep Stack Society
    'fade0000-0000-0000-0000-000000000001'::uuid   -- Midway Union
  ];
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'service_role_only' USING ERRCODE = '42501';
  END IF;

  IF p_club_id = ANY (v_protected) THEN
    RETURN jsonb_build_object('success', false, 'error', 'that is a real Club Arena estate, not a fixture');
  END IF;

  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF v_club.id IS NULL THEN
    RETURN jsonb_build_object('success', true, 'already_gone', true, 'club_id', p_club_id);
  END IF;

  IF v_club.name NOT LIKE 'Crest Cert %' AND v_club.name NOT LIKE 'Preset Crest Cert %' THEN
    RETURN jsonb_build_object('success', false, 'error', 'not a certification fixture by name',
                              'name', v_club.name);
  END IF;
  IF v_club.union_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'a fixture never belongs to a union');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tables t WHERE t.club_id = p_club_id)
     OR EXISTS (SELECT 1 FROM public.tournaments t WHERE t.club_id = p_club_id)
     OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id = p_club_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'this club has played: it is not a fixture');
  END IF;

  SELECT count(*) INTO v_members FROM public.club_members m WHERE m.club_id = p_club_id;
  SELECT count(*) INTO v_bad
    FROM public.club_members m
    LEFT JOIN auth.users u ON u.id = m.user_id
   WHERE m.club_id = p_club_id
     AND NOT (
       COALESCE(u.email, '') LIKE '%@smarter-poker.invalid'
       OR COALESCE(u.email, '') LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
     );
  IF v_bad > 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'a real member holds this club',
                              'non_cert_members', v_bad);
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members m
              WHERE m.club_id = p_club_id
                AND (COALESCE(m.chip_balance, 0) <> 0 OR COALESCE(m.promo_balance, 0) <> 0)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'a fixture member still holds chips');
  END IF;

  /* RETIRE THE CHIPS FIRST. chip_retirement is a non-circulating store, so the
     supply meter reads this as a burn and not as chips vanishing. */
  v_retired := round(COALESCE(v_club.chip_treasury, 0)
                   + COALESCE(v_club.chip_pool, 0)
                   + COALESCE(v_club.promo_balance, 0)
                   + COALESCE(v_club.insurance_balance, 0), 2);

  IF v_retired <> 0 THEN
    PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL,
                                        'cert-retire:' || p_club_id::text, NULL);
    UPDATE public.clubs
       SET chip_treasury     = 0,
           chip_pool         = 0,
           promo_balance     = 0,
           insurance_balance = 0,
           updated_at        = now()
     WHERE id = p_club_id;
    PERFORM set_config('app.ledger_category', '', true);
    PERFORM set_config('app.ledger_counterparty', '', true);
  END IF;

  /* Both append-only doors, opened by name and closed again below. */
  PERFORM set_config('app.ledger_maintenance', v_reason || ':' || p_club_id::text, true);
  PERFORM set_config('app.game_management_retention', 'on', true);

  /* Order matters. The journal rows go first (their club still exists, so the
     archive records a complete row). The members go next, while the club is
     still there for the event their removal emits. Then that event, and only
     then the club itself. */
  DELETE FROM public.chip_transactions WHERE club_id = p_club_id;
  GET DIAGNOSTICS v_tx = ROW_COUNT;

  DELETE FROM public.club_members WHERE club_id = p_club_id;

  DELETE FROM public.game_management_events WHERE club_id = p_club_id;
  GET DIAGNOSTICS v_ev = ROW_COUNT;

  -- The notice-access projection is current state, not history, and its
  -- foreign key would refuse the club delete (20261121005200).
  DELETE FROM public.club_notice_access_events WHERE club_id = p_club_id;

  DELETE FROM public.clubs WHERE id = p_club_id;

  PERFORM set_config('app.ledger_maintenance', '', true);
  PERFORM set_config('app.game_management_retention', '', true);

  RETURN jsonb_build_object('success', true, 'club_id', p_club_id, 'name', v_club.name,
                            'chips_retired', v_retired, 'members_removed', v_members,
                            'journal_rows_archived', v_tx, 'events_removed', v_ev);
END
$function$
;
