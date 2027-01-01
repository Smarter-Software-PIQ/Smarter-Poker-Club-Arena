-- Real add-on reader and immutable writer. Narrow the week projection to the
-- seeded hands, keeping actual receipt, ownership and carry checks intact.
SELECT pg_temp.seed_race('aaaa0000-0000-0000-0000-000000000001',300002,'2026-09-15 10:05:20+00',15.52,15.52,84.48,'addon',0,100,NULL);
SELECT pg_temp.seed_race('aaaa0000-0000-0000-0000-000000000002',300012,'2026-09-15 11:05:20+00',15.52,15.52,84.48,'addon',0,99.99,NULL);
INSERT INTO public.cash_hand_provenance_receipts(table_id,hand_number,manifest_id,hand_id)
 SELECT table_id,hand_number,id,gen_random_uuid() FROM public.cash_hand_participant_manifests
 WHERE hand_number IN (300003,300013);
CREATE FUNCTION public.fn_union_pnl_week_shaped_hands(uuid,timestamptz,timestamptz,boolean)
RETURNS SETOF public.union_pnl_cash_outcomes LANGUAGE sql AS $$
 SELECT * FROM public.union_pnl_cash_outcomes WHERE game_scope->>'game_union_id'=$1::text
 AND recognized_at >= $2 AND recognized_at < $3 AND hand_number IN (300002,300012) AND $4
$$;
DO $$ BEGIN
 IF EXISTS(SELECT FROM public.union_pnl_cash_outcomes o WHERE hand_number IN (300002,300012)
 AND public.fn_union_pnl_cash_outcome_accepted(o)) THEN RAISE EXCEPTION 'unexpected initial acceptance'; END IF;
END $$;
CREATE FUNCTION pg_temp.certify() RETURNS void LANGUAGE plpgsql AS $fixture$
DECLARE v_union record; v_from timestamptz:='2026-09-14 07:00Z'; v_end timestamptz:='2026-09-21 07:00Z';
BEGIN
 SELECT 'fade0000-0000-0000-0000-000000000001'::uuid AS id INTO v_union;
-- INSERT CLOSE BLOCK
END $fixture$;
SELECT pg_temp.certify();
SELECT pg_temp.certify();
DO $$ BEGIN
 IF (SELECT count(*) FROM public.union_pnl_cash_outcome_resolutions WHERE hand_number IN (300002,300012))<>1
 OR NOT EXISTS(SELECT FROM public.union_pnl_cash_outcomes o WHERE hand_number=300002 AND public.fn_union_pnl_cash_outcome_accepted(o))
 OR EXISTS(SELECT FROM public.union_pnl_cash_outcomes o WHERE hand_number=300012 AND public.fn_union_pnl_cash_outcome_accepted(o))
 THEN RAISE EXCEPTION 'late credit receipt or rejection failed'; END IF;
 RAISE NOTICE 'PASS weekly late credit survives replay, one cent short stays blocked';
END $$;
