#!/usr/bin/env bash
# Many players on one Diamond Spins pool at once, through the real contract 7 doors,
# committed, on a private copy. Usage: script <psql-socket-dir> <port> <template-db> [clients] [spins-per-client]
set -euo pipefail
pgbin=${PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}
socket=${1:?socket}; port=${2:?port}; template=${3:?template}; clients=${4:-8}; spins=${5:-60}
base=("$pgbin/psql" -Xq -v ON_ERROR_STOP=1 -h "$socket" -p "$port" -U postgres)
[[ $("${base[@]}" -At -d "$template" -c "SELECT count(*) FROM public.ca_financial_epochs WHERE name='Isolated Diamond financial probe' AND is_current") == 1 ]] || { echo 'Private accounting fixture required' >&2; exit 1; }
db="diamond_pool_race_$$"
"$pgbin/createdb" -h "$socket" -p "$port" -U postgres -T "$template" "$db"
work=$(mktemp -d "${TMPDIR:-/tmp}/ds7.XXXXXX")
trap 'wait 2>/dev/null || true; "$pgbin/dropdb" -h "$socket" -p "$port" -U postgres --if-exists --force "$db"; rm -rf "$work"' EXIT
db_psql=("${base[@]}" -d "$db")
"${db_psql[@]}" -v clients="$clients" >"$work/setup.out" 2>&1 <<'SQL' || { cat "$work/setup.out" >&2; exit 1; }
SELECT set_config('request.jwt.claims','{"role":"service_role"}',false);
UPDATE public.wheel_configs SET enabled=true,min_seconds_between_spins=0,max_spins_per_player_per_day=1000000,purchased_only=false,exposure_allowance_chips=1000000 WHERE host_id='d1000000-0000-4000-8000-000000000003';
INSERT INTO public.diamond_game_configs(host_id,host_kind,game,enabled) SELECT 'd1000000-0000-4000-8000-000000000003','club',y,true FROM unnest(ARRAY['plinko','crash','crossing','mines']) y ON CONFLICT DO NOTHING;
UPDATE public.diamond_game_configs SET enabled=true,min_seconds_between_rounds=0,exposure_allowance_chips=1000000,max_multiplier_cents=2000 WHERE host_id='d1000000-0000-4000-8000-000000000003';
INSERT INTO auth.users(id) SELECT ('d7000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,:clients) i ON CONFLICT DO NOTHING;
INSERT INTO auth.sessions(id) SELECT ('d7000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,:clients) i ON CONFLICT DO NOTHING;
INSERT INTO public.profiles(id) SELECT ('d7000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,:clients) i ON CONFLICT DO NOTHING;
INSERT INTO public.club_members(club_id,user_id,role,status) SELECT 'd1000000-0000-4000-8000-000000000003',('d7000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'player','active' FROM generate_series(1,:clients) i ON CONFLICT DO NOTHING;
SELECT public.add_diamonds_to_balance(('d7000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,5000000,'adjustment','Private pool race','pool-race-'||i,NULL) FROM generate_series(1,:clients) i;
UPDATE public.diamond_wheel_release SET enabled=true,contract_version=7;
CREATE PROCEDURE public.race(u uuid,n integer) LANGUAGE plpgsql AS $$
DECLARE i integer; id uuid; r jsonb; g jsonb; seed text; e bigint;
BEGIN
 FOR i IN 1..n LOOP
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','session_id',u)::text,true);
  id:=gen_random_uuid(); seed:=md5(random()::text)||md5(random()::text); e:=(ARRAY[2,50,100,250,500,1000])[1+floor(random()*6)];
  INSERT INTO public.wheel_seed_commits(id,user_id,server_seed,server_seed_hash) VALUES(id,u,seed,encode(extensions.digest(seed,'sha256'),'hex'));
  r:=public.fn_wheel_spin_v7('d1000000-0000-4000-8000-000000000003',id,'race',e,'paid',NULL);
  IF r->>'ok'<>'true' THEN RAISE EXCEPTION 'spin refused: %',r; END IF; COMMIT;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','session_id',u)::text,true);
  IF r ? 'bonus' THEN id:=gen_random_uuid(); seed:=md5(random()::text)||md5(random()::text);
   INSERT INTO public.diamond_game_commits(id,user_id,game,server_seed,server_seed_hash) VALUES(id,u,r#>>'{bonus,game}',seed,encode(extensions.digest(seed,'sha256'),'hex'));
   g:=public.fn_wheel_bonus_start((r#>>'{bonus,id}')::uuid,id,'race',false,NULL,CASE WHEN r#>>'{bonus,game}'='plinko' THEN (r#>>'{bonus,base_diamonds}')::bigint END,NULL,NULL,NULL);
   IF g->>'ok'<>'true' THEN RAISE EXCEPTION 'play refused: %',g; END IF;
  ELSIF r#>'{outcome,cards}' IS NOT NULL THEN g:=public.fn_wheel_diamond_cards_pick((r#>>'{outcome,cards,award_id}')::uuid,(1+floor(random()*3))::smallint);
   IF g->>'ok'<>'true' THEN RAISE EXCEPTION 'card refused: %',g; END IF; END IF;
  COMMIT;
 END LOOP;
END $$;
SQL
pids=()
for ((i=1;i<=clients;i++)); do "${db_psql[@]}" -c "CALL public.race(('d7000000-0000-4000-8000-'||lpad('$i',12,'0'))::uuid,$spins)" >"$work/$i.out" 2>&1 & pids+=($!); done
failed=0; for p in "${pids[@]}"; do wait "$p" || failed=1; done
if [[ $failed == 1 ]]; then grep -h ERROR "$work"/*.out | head -5 >&2; exit 1; fi
"${db_psql[@]}" 2>&1 <<'SQL'
DO $$
DECLARE entries numeric; bad text; n bigint; ret numeric; games bigint; awards numeric; other numeric;
BEGIN
 SELECT count(*),sum(spin_price_diamonds) INTO n,entries FROM public.wheel_spins WHERE receipt_v2->>'contract_version'='7';
 -- Every counter equals what the settled rows add up to, to the cent.
 SELECT string_agg(q.component||': '||to_jsonb(q)::text,'; ') INTO bad FROM public.diamond_spin_pool q JOIN public.fn_diamond_sealed_slices() s USING(component)
  LEFT JOIN (SELECT game,sum(base_paid+extra_paid) paid,sum(extra_paid) extra,count(*) rounds FROM public.diamond_sealed_awards WHERE status='played' GROUP BY game) a ON a.game=q.component
  WHERE q.collected<>(SELECT sum(spin_price_diamonds::numeric*s.ppm/1000000) FROM public.wheel_spins WHERE receipt_v2->>'contract_version'='7')
   OR q.owed<>0 OR q.extra_reserved<>0
   OR (q.component<>'wheel' AND (q.paid,q.extra_paid,q.rounds) IS DISTINCT FROM (COALESCE(a.paid,0),COALESCE(a.extra,0),COALESCE(a.rounds,0)))
   OR (q.component='wheel' AND q.paid<>(SELECT COALESCE(sum(CASE WHEN outcome_kind='chips' THEN prize_value_chips*100 WHEN receipt_v2#>>'{secondary,outcome,kind}'='chips' THEN (receipt_v2#>>'{secondary,outcome,amount}')::numeric*100 ELSE 0 END),0) FROM public.wheel_spins WHERE receipt_v2->>'contract_version'='7')
     +(SELECT COALESCE(sum(paid_diamonds),0) FROM public.wheel_card_awards WHERE status='picked'));
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'Pool does not equal its rounds: %',bad; END IF;
 IF EXISTS(SELECT 1 FROM public.diamond_spin_pool q LEFT JOIN (SELECT component,sum(collected) c,sum(paid) p,sum(extra) x FROM public.diamond_spin_returns_daily WHERE book='paid' GROUP BY 1) d USING(component) WHERE (q.collected,q.paid,q.extra_paid) IS DISTINCT FROM (d.c,d.p,d.x)) THEN
  RAISE EXCEPTION 'Daily rows do not equal the pool'; END IF;
 IF EXISTS(SELECT 1 FROM public.diamond_game_pools WHERE reserved_chips<>0) OR EXISTS(SELECT 1 FROM public.wheel_bonus_awards WHERE status<>'redeemed') THEN RAISE EXCEPTION 'Something stayed reserved'; END IF;
 IF EXISTS(SELECT 1 FROM public.diamond_sealed_awards WHERE extra_reserved*2>greatest(available_cents,0)) THEN RAISE EXCEPTION 'A top-up passed half the surplus'; END IF;
 SELECT sum(paid)/sum(collected) INTO ret FROM public.diamond_spin_pool; SELECT count(*) INTO games FROM public.diamond_sealed_awards;
 RAISE NOTICE 'PASS Pool race: % committed spins, % games, every counter equals its rows, daily rows equal the pool, realised return %',n,games,round(ret,4);
END $$;
SQL
