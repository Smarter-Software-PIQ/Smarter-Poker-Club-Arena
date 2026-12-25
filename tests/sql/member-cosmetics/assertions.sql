\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p_name text, p_pass boolean, p_detail text DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_pass IS NOT TRUE THEN RAISE EXCEPTION 'FAILED %: %', p_name, p_detail; END IF;
  RAISE NOTICE 'ok %', p_name;
END $$;
CREATE FUNCTION pg_temp.pay(p_user uuid, p_month integer) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.vip_paid_invoice_terms
  VALUES ('in_' || left(p_user::text, 8) || '_' || p_month, 'sub_' || left(p_user::text, 8), p_user,
          CASE WHEN p_month = 1 THEN 'signup' ELSE 'renewal' END,
          timestamptz '2026-01-01' + make_interval(months => p_month - 1),
          timestamptz '2026-01-01' + make_interval(months => p_month),
          timestamptz '2026-01-01' + make_interval(months => p_month - 1)) $$;
CREATE FUNCTION pg_temp.owns(p_user uuid) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(avatar_id, ',' ORDER BY avatar_id), '') FROM public.avatar_unlocks WHERE user_id = p_user $$;

DO $$
DECLARE
  old constant uuid := '00000000-0000-4000-8000-000000000001';
  u constant uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  v constant uuid := 'bbbbbbbb-0000-4000-8000-000000000001';
  w constant uuid := 'cccccccc-0000-4000-8000-000000000001';
  x constant uuid := 'dddddddd-0000-4000-8000-000000000001';
  before text;
BEGIN
  PERFORM pg_temp.ok('a month paid before the migration has its cosmetic',
    pg_temp.owns(old) = 'aura_frost', pg_temp.owns(old));

  PERFORM pg_temp.ok('the migration probe left nothing behind',
    pg_temp.owns('00000000-0000-4000-8000-000000000002') = ''
    AND (SELECT count(*) FROM public.vip_paid_invoice_terms) = 1);

  PERFORM pg_temp.ok('a signup older than the invoice table counts, and one taken back does not',
    pg_temp.owns('00000000-0000-4000-8000-000000000003') = 'aura_frost'
    AND pg_temp.owns('00000000-0000-4000-8000-000000000004') = '');
  INSERT INTO public.vip_paid_invoice_terms VALUES
    ('in_older_2', 'sub_older', '00000000-0000-4000-8000-000000000003', 'renewal', now(), now() + interval '1 month', now()),
    ('in_older_3', 'sub_older', '00000000-0000-4000-8000-000000000003', 'renewal', now() + interval '1 month', now() + interval '2 months', now());
  PERFORM pg_temp.ok('that member reaches the first loyalty frame on their third month, not their fourth',
    pg_temp.owns('00000000-0000-4000-8000-000000000003') = 'aura_frost,aura_neon,frame_emerald,frame_obsidian',
    pg_temp.owns('00000000-0000-4000-8000-000000000003'));

  INSERT INTO public.profiles (id, is_vip) VALUES (u, true), (v, true), (w, true), (x, true);
  PERFORM pg_temp.pay(u, 1);
  PERFORM pg_temp.ok('a paid month gives one cosmetic', pg_temp.owns(u) = 'aura_frost', pg_temp.owns(u));
  PERFORM public.fn_vip_grant_member_cosmetics(u), public.fn_vip_grant_member_cosmetics(u);
  PERFORM pg_temp.ok('running it again gives nothing',
    pg_temp.owns(u) = 'aura_frost' AND (SELECT count(*) FROM public.vip_member_cosmetic_grants WHERE user_id = u) = 1);
  INSERT INTO public.vip_paid_invoice_terms SELECT * FROM public.vip_paid_invoice_terms WHERE user_id = u ON CONFLICT DO NOTHING;
  PERFORM pg_temp.ok('the same invoice settled twice gives nothing', pg_temp.owns(u) = 'aura_frost');

  PERFORM pg_temp.pay(u, 2);
  PERFORM pg_temp.ok('two months, two cosmetics, no loyalty frame yet',
    pg_temp.owns(u) = 'aura_frost,frame_emerald', pg_temp.owns(u));
  PERFORM pg_temp.pay(u, 3);
  PERFORM pg_temp.ok('the third month adds the first loyalty frame',
    pg_temp.owns(u) = 'aura_frost,aura_neon,frame_emerald,frame_obsidian', pg_temp.owns(u));

  -- Kept after VIP ends; what was only worn as a member is not.
  UPDATE public.profiles SET is_vip = false, vip_expires_at = now() - interval '1 day' WHERE id = u;
  PERFORM pg_temp.ok('kept after VIP ends',
    public.sp_cosmetic_is_owned(u, 'frame-obsidian', 'frame') AND public.sp_cosmetic_is_owned(u, 'aura-frost', 'aura')
    AND NOT public.sp_cosmetic_is_owned(u, 'frame-diamond', 'frame'));

  PERFORM pg_temp.pay(u, n) FROM generate_series(4, 13) n;
  PERFORM pg_temp.ok('thirteen months give all ten gifts, the three frames and never gold',
    (SELECT count(*) = 13 AND bool_and(avatar_id <> 'frame_gold') FROM public.avatar_unlocks WHERE user_id = u)
    AND (SELECT array_agg(paid_month ORDER BY paid_month) FROM public.vip_member_cosmetic_grants
          WHERE user_id = u AND kind = 'loyalty') = ARRAY[3, 6, 12], pg_temp.owns(u));
  PERFORM pg_temp.ok('a month with no art left stays owed, and nothing is refused',
    (SELECT count(*) FROM public.vip_member_cosmetic_grants WHERE user_id = u AND kind = 'monthly') = 10
    AND (SELECT count(*) FROM public.vip_paid_invoice_terms WHERE user_id = u) = 13
    AND NOT EXISTS (SELECT 1 FROM public.financial_alerts));

  -- One already owned, under the spelling another producer wrote.
  INSERT INTO public.avatar_unlocks (user_id, avatar_id) VALUES (v, 'aura-frost');
  PERFORM pg_temp.pay(v, 1);
  PERFORM pg_temp.ok('a member who owns the first gift is given the next',
    pg_temp.owns(v) = 'aura-frost,frame_emerald', pg_temp.owns(v));

  -- No paid invoice, nothing: a free week, a pass, Lifetime and an operator grant write none.
  PERFORM pg_temp.ok('a VIP who has not paid is given nothing',
    public.fn_vip_grant_member_cosmetics(w) = 0 AND pg_temp.owns(w) = '');

  -- A fault never costs the payment; the next month gives both.
  ALTER TABLE public.avatar_unlocks ADD CONSTRAINT refuse_x CHECK (user_id <> 'dddddddd-0000-4000-8000-000000000001') NOT VALID;
  PERFORM pg_temp.pay(x, 1);
  PERFORM pg_temp.ok('a fault keeps the payment and is written down',
    EXISTS (SELECT 1 FROM public.vip_paid_invoice_terms WHERE user_id = x) AND pg_temp.owns(x) = ''
    AND (SELECT count(*) FROM public.vip_member_cosmetic_grants WHERE user_id = x) = 0
    AND (SELECT count(*) FROM public.financial_alerts WHERE source = 'vip_member_cosmetic' AND context->>'user_id' = x::text) = 1);
  ALTER TABLE public.avatar_unlocks DROP CONSTRAINT refuse_x;
  PERFORM pg_temp.pay(x, 2);
  PERFORM pg_temp.ok('the next paid month gives what was missed', pg_temp.owns(x) = 'aura_frost,frame_emerald', pg_temp.owns(x));
END $$;

DO $$
DECLARE v_role text; v_sql text; v_refused integer := 0;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_sql IN ARRAY ARRAY[
      'SELECT public.fn_vip_grant_member_cosmetics(gen_random_uuid())',
      'SELECT * FROM public.fn_vip_member_cosmetics()',
      'SELECT * FROM public.fn_vip_paid_invoices(NULL)',
      'SELECT * FROM public.vip_member_cosmetic_grants',
      'INSERT INTO public.avatar_unlocks (user_id, avatar_id) VALUES (gen_random_uuid(), ''frame_royal'')'
    ] LOOP
      BEGIN
        EXECUTE format('SET LOCAL ROLE %I', v_role);
        EXECUTE v_sql;
      EXCEPTION WHEN insufficient_privilege THEN v_refused := v_refused + 1;
      END;
      RESET ROLE;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.ok('a browser can neither give itself one nor read the record', v_refused = 10, v_refused::text);
END $$;
