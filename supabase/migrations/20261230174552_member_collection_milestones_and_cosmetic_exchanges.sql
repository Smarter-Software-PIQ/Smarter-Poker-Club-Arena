-- @live-proof: has_function_privilege('authenticated','public.sp_reward_collection(text,text,text)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_collection(text,text,text)','EXECUTE')
-- @live-proof: NOT has_table_privilege('authenticated','smarter_private.collection_receipts','INSERT') AND NOT has_table_privilege('authenticated','smarter_private.collection_preferences','UPDATE')
-- A cosmetic credit is a unique source receipt. No wallet or paid feature is involved.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

CREATE TABLE smarter_private.collection_preferences (
 user_id uuid PRIMARY KEY REFERENCES smarter_private.daily_v1_members(user_id),
 favorites text[] NOT NULL DEFAULT '{}',
 presets jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(presets)='object')
);
CREATE TABLE smarter_private.collection_receipts (
 user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
 source_key text NOT NULL,
 item text REFERENCES smarter_private.daily_v1_items(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,source_key),
 CHECK(item IS NOT NULL OR source_key LIKE 'day:%')
);
CREATE INDEX collection_receipts_item_idx ON smarter_private.collection_receipts (item);
ALTER TABLE smarter_private.collection_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.collection_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.collection_preferences, smarter_private.collection_receipts FROM PUBLIC, anon, authenticated, service_role;

-- Freeze a choice's month to the earned date, even if the chest is opened later.
CREATE FUNCTION smarter_private.collection_set(d date) RETURNS text[]
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(array_agg(id ORDER BY rank),'{}') FROM (
  SELECT id, (row_number() OVER (ORDER BY id) + extract(month FROM d)::int * 3) % 8 AS rank
  FROM smarter_private.daily_v1_items WHERE kind='Permanent Cosmetic' AND feature IS NULL AND duration_hours IS NULL
 ) entries WHERE rank < 4
$$;
REVOKE ALL ON FUNCTION smarter_private.collection_set(date) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.sp_reward_collection(p_action text DEFAULT 'status',p_key text DEFAULT '',p_item text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 u uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date;
 pref smarter_private.collection_preferences; next_day smarter_private.daily_v1_days;
 look text[]; candidates text[]; choice text; token text; credits text[];
 available text[]; source text; slots jsonb; features jsonb; history jsonb;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='28000'; END IF;
 IF NOT smarter_private.daily_v1_uses_program(u,d) THEN RETURN jsonb_build_object('error','member_required'); END IF;
 IF p_action IS NULL OR p_action NOT IN ('status','favorite','remove','save','apply','unequip','choose','exchange')
 OR p_key IS NULL OR p_item IS NULL OR length(p_key)>128 OR length(p_item)>128 THEN
  RETURN jsonb_build_object('error','invalid_request');
 END IF;
 IF p_action <> 'status' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0));
  IF NOT EXISTS(SELECT FROM smarter_private.daily_v1_rollout WHERE mode='active') OR
    NOT EXISTS(SELECT FROM smarter_private.daily_v1_members WHERE user_id=u) THEN
   RETURN jsonb_build_object('error','collection_unavailable');
  END IF;
 END IF;
 SELECT * INTO pref FROM smarter_private.collection_preferences WHERE user_id=u;
 pref.favorites:=coalesce(pref.favorites,'{}'); pref.presets:=coalesce(pref.presets,'{}');
 IF p_action IN ('favorite','remove','save','apply','unequip') THEN
  IF p_action IN ('favorite','remove') THEN
   IF p_action='favorite' AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_ownership WHERE user_id=u AND item=p_item) THEN
    RETURN jsonb_build_object('error','not_owned');
   END IF;
   pref.favorites:=array_remove(pref.favorites,p_item);
   IF p_action='favorite' THEN pref.favorites:=array_append(pref.favorites,p_item); END IF;
  ELSIF p_action='unequip' THEN
   UPDATE smarter_private.daily_v1_ownership SET equipped_at=NULL WHERE user_id=u AND item=p_item AND equipped_at IS NOT NULL;
  ELSIF p_key NOT IN ('1','2','3') THEN RETURN jsonb_build_object('error','invalid_preset');
  ELSIF p_action='save' THEN
   SELECT array_agg(item ORDER BY item) INTO look FROM smarter_private.daily_v1_ownership
   WHERE user_id=u AND equipped_at IS NOT NULL AND (active_until IS NULL OR active_until>now())
   AND smarter_private.daily_v1_item_slot(item) IS NOT NULL;
   IF look IS NULL THEN RETURN jsonb_build_object('error','nothing_equipped'); END IF;
   pref.presets:=jsonb_set(pref.presets,ARRAY[p_key],to_jsonb(look));
  ELSE
   -- Applying a saved look never restarts a timer or activates a replacement trial.
   look:=ARRAY(SELECT jsonb_array_elements_text(pref.presets->p_key));
   IF cardinality(look)=0 OR EXISTS(SELECT FROM unnest(look) AS x(k) WHERE NOT EXISTS(
    SELECT FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.item=k
    AND (o.duration_hours IS NULL OR o.active_until>now()))) THEN
    RETURN jsonb_build_object('error','preset_expired');
   END IF;
   UPDATE smarter_private.daily_v1_ownership SET equipped_at=NULL WHERE user_id=u AND equipped_at IS NOT NULL;
   UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now() WHERE user_id=u AND item=ANY(look)
    AND earned_on=(SELECT max(held.earned_on) FROM smarter_private.daily_v1_ownership held
     WHERE held.user_id=u AND held.item=o.item AND (held.duration_hours IS NULL OR held.active_until>now()));
  END IF;
  IF p_action IN ('favorite','remove','save') THEN
   INSERT INTO smarter_private.collection_preferences(user_id,favorites,presets) VALUES(u,pref.favorites,pref.presets)
    ON CONFLICT(user_id) DO UPDATE SET favorites=excluded.favorites,presets=excluded.presets;
  END IF;
 END IF;
 SELECT a.* INTO next_day FROM smarter_private.daily_v1_days a WHERE a.user_id=u AND a.lane='arena'
 AND a.reward_date<=d AND 1+(a.ordinal-1)%30 IN (7,14,21,28,30)
 AND (smarter_private.daily_v1_terms(a.reward_date)).version>3
 AND NOT EXISTS(SELECT FROM smarter_private.collection_receipts r WHERE r.user_id=u AND r.source_key='day:'||a.ordinal)
 ORDER BY a.ordinal LIMIT 1;
 IF next_day.ordinal IS NOT NULL THEN
  source:='day:'||next_day.ordinal;
  candidates:=ARRAY(SELECT k FROM unnest(smarter_private.collection_set(next_day.reward_date)) x(k)
   WHERE smarter_private.daily_v1_available(u,k) ORDER BY k);
 END IF;
 IF p_action='choose' AND p_key=source THEN
  IF p_item='credit' AND cardinality(candidates)=0 THEN choice:=NULL;
  ELSIF p_item='surprise' AND cardinality(candidates)>0 THEN choice:=candidates[1+floor(random()*cardinality(candidates))::int];
  ELSIF p_item=ANY(candidates) THEN choice:=p_item;
  ELSE RETURN jsonb_build_object('error','choice_changed'); END IF;
  INSERT INTO smarter_private.collection_receipts(user_id,source_key,item) VALUES(u,source,choice);
  IF choice IS NOT NULL THEN PERFORM smarter_private.daily_v1_add_item(u,choice,d); END IF;
  RETURN public.sp_reward_collection() || jsonb_build_object('received',coalesce(choice,'credit'));
 END IF;
 -- Each duplicate permanent display beyond the first produces one immutable credit.
 -- Keep the original ownership journal intact, including equipped displays.
 WITH copies AS (
  SELECT o.item,o.earned_on,row_number() OVER(PARTITION BY o.item ORDER BY o.earned_on) AS n
  FROM smarter_private.daily_v1_ownership o JOIN smarter_private.daily_v1_items i ON i.id=o.item
  WHERE o.user_id=u AND i.kind IN ('Cabinet Display','Permanent Cosmetic') AND i.feature IS NULL AND o.duration_hours IS NULL
 ), sources AS (
  SELECT 'copy:'||item||':'||to_char(earned_on,'YYYYMMDD') AS id FROM copies WHERE n>1
  UNION ALL SELECT 'month:'||to_char(d,'YYYYMM') WHERE cardinality(smarter_private.collection_set(d))=4
    AND NOT EXISTS(SELECT FROM unnest(smarter_private.collection_set(d)) AS piece(k)
      WHERE smarter_private.daily_v1_available(u,k))
  UNION ALL SELECT 'full:'||source_key FROM smarter_private.collection_receipts WHERE user_id=u AND item IS NULL
 )
 SELECT coalesce(array_agg(id ORDER BY (id LIKE 'month:%') DESC,id),'{}') INTO credits FROM sources WHERE NOT EXISTS(
  SELECT FROM smarter_private.collection_receipts r WHERE r.user_id=u AND r.source_key=sources.id);
 SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO available FROM smarter_private.daily_v1_items i
 WHERE i.kind IN ('Cabinet Display','Permanent Cosmetic') AND i.duration_hours IS NULL AND i.feature IS NULL
 AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.item=i.id);
 IF p_action='exchange' AND p_key=ANY(credits) AND p_item=ANY(available) THEN
  INSERT INTO smarter_private.collection_receipts(user_id,source_key,item) VALUES(u,p_key,p_item);
  PERFORM smarter_private.daily_v1_add_item(u,p_item,d);
  RETURN public.sp_reward_collection() || jsonb_build_object('received',p_item);
 END IF;
 IF p_action IN ('choose','exchange') THEN
  SELECT coalesce(item,'credit') INTO token FROM smarter_private.collection_receipts WHERE user_id=u AND source_key=p_key;
  IF token IS NULL THEN RETURN jsonb_build_object('error','choice_changed'); END IF;
  RETURN public.sp_reward_collection() || jsonb_build_object('received',token);
 END IF;
 SELECT jsonb_object_agg(i.id,smarter_private.daily_v1_item_slot(i.id)) INTO slots FROM smarter_private.daily_v1_items i
 WHERE smarter_private.daily_v1_item_slot(i.id) IS NOT NULL;
 SELECT jsonb_object_agg(i.id,jsonb_build_object('left',f.remaining,'ends',f.next_expiry,'feature',i.feature))
 INTO features FROM smarter_private.daily_v1_items i CROSS JOIN LATERAL (
  SELECT coalesce(sum(uses_remaining),0) remaining,min(expires_at) next_expiry FROM public.feature_purchases fpool
  WHERE fpool.user_id=u AND fpool.feature=i.feature AND fpool.source='daily_bonus' AND uses_remaining>0 AND (expires_at IS NULL OR expires_at>now())
 ) f WHERE i.feature IS NOT NULL;
 SELECT coalesce(jsonb_agg(to_jsonb(rec) ORDER BY rec.created_at DESC),'[]') INTO history FROM
  (SELECT source_key,item,created_at FROM smarter_private.collection_receipts WHERE user_id=u ORDER BY created_at DESC LIMIT 30) rec;
 RETURN jsonb_build_object('favorites',pref.favorites,'presets',pref.presets,'slots',coalesce(slots,'{}'),
 'features',coalesce(features,'{}'),'month',smarter_private.collection_set(d),'credits',cardinality(credits),
 'token',credits[1],'exchange',available,'history',history,'chest',CASE WHEN source IS NOT NULL THEN
 jsonb_build_object('key',source,'day',next_day.ordinal,'date',next_day.reward_date,'options',candidates) END);
END $$;
REVOKE ALL ON FUNCTION public.sp_reward_collection(text,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.sp_reward_collection(text,text,text) TO authenticated;
-- @probe-for: public.sp_reward_collection
DO $probe$
DECLARE nobody uuid:=gen_random_uuid();
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',nobody)::text,true),
  set_config('request.jwt.claim.sub',nobody::text,true);
 IF public.sp_reward_collection('choose','day:7','surprise')->>'error' IS DISTINCT FROM 'member_required' THEN
  RAISE EXCEPTION 'An unknown member reached the collection';
 END IF;
 IF EXISTS(SELECT FROM smarter_private.daily_v1_items) AND cardinality(smarter_private.collection_set(current_date))<>4 THEN
  RAISE EXCEPTION 'Monthly cosmetic set incomplete';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
