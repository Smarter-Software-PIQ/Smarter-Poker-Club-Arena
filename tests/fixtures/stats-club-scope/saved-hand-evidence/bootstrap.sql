-- The four relations the reader joins, with the live column rules.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.hand_history(id uuid PRIMARY KEY, started_at timestamptz, ended_at timestamptz, actions jsonb, big_blind numeric);
CREATE TABLE public.ca_hand_stat_intervals(hand_id uuid PRIMARY KEY, started_at timestamptz NOT NULL, ended_at timestamptz NOT NULL);
CREATE TABLE public.ca_hand_postflop_aggression(hand_id uuid, user_id uuid, bet_raise_actions smallint NOT NULL, call_actions smallint NOT NULL, PRIMARY KEY(hand_id,user_id));

-- 3,200 hands. The low five bits of n choose which evidence each one has:
-- 1 saved pair, 2 saved times, 4 hand record kept, 8 legacy pair, 16 cash.
CREATE FUNCTION public.t_hand(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('98000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid $$;
INSERT INTO public.hand_history SELECT t_hand(n), '2026-10-29Z'::timestamptz+n*interval '40 s',
  '2026-10-29Z'::timestamptz+n*interval '40 s'+(n%90)*interval '1 s',
  jsonb_build_array(jsonb_build_object('userId','20000000-0000-0000-0000-000000000001','action',CASE WHEN n%3=0 THEN 'call' ELSE 'bet' END,'stage','flop','amount',2),
                    jsonb_build_object('userId','20000000-0000-0000-0000-000000000001','action','call','stage','turn','amount',2)), 1
  FROM generate_series(0,3199) n WHERE n&4>0;
INSERT INTO public.ca_hand_stat_intervals SELECT t_hand(n), '2026-10-29Z'::timestamptz+n*interval '41 s', '2026-10-29Z'::timestamptz+n*interval '41 s'+interval '50 s'
  FROM generate_series(0,3199) n WHERE n&2>0;
INSERT INTO public.ca_hand_postflop_aggression SELECT t_hand(n),'20000000-0000-0000-0000-000000000001',n%4,1+n%2 FROM generate_series(0,3199) n WHERE n&1>0;
-- Another player's pair on a hand this player has none for must not count as saved.
INSERT INTO public.ca_hand_postflop_aggression SELECT t_hand(n),'20000000-0000-0000-0000-000000000002',9,9 FROM generate_series(0,3199) n WHERE n&1=0;
ANALYZE;
