-- Each month offers its own four pieces. Until now every month drew four of the
-- same eight cosmetics, so by the second month a chest held things already owned.
-- Table art and profile art only: nothing is sold, no Diamonds move, and the
-- original eight keep their place in the calendar and in credit exchanges.
-- @replaces-md5: smarter_private.collection_set(date)=de9f2d411607e96048cc15d3900b7470
-- @replaces-md5: smarter_private.daily_v1_item_slot(text)=f8304ff4336d94ef79aeb121eea0f71f
-- @live-proof: cardinality(smarter_private.collection_set('2027-01-15'::date))=4 AND smarter_private.collection_set('2027-01-15'::date)<>smarter_private.collection_set('2026-12-15'::date)
-- @live-proof: NOT has_table_privilege('authenticated','smarter_private.reward_month_sets','SELECT') AND NOT has_table_privilege('anon','smarter_private.reward_month_sets','SELECT')
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

-- A kind of its own: the credit exchange and the Hub's spare-choice list read
-- 'Permanent Cosmetic', so a piece can only come from its own month's chests.
INSERT INTO smarter_private.daily_v1_items(id,label,kind,art)
SELECT 'cosmetic-'||s.key||'-'||p.slot, s.theme||' '||p.label, 'Monthly Cosmetic', s.key||p.slot
FROM (VALUES ('m2701','North Star'),('m2702','Open Heart'),('m2703','Lucky Club'),('m2704','Spring Rain'),
 ('m2705','First Bloom'),('m2706','High Sun'),('m2707','Summer Storm'),('m2708','Deep Wave'),
 ('m2709','Summit'),('m2710','Blue Flame'),('m2711','Falling Leaf'),('m2712','Evergreen')) s(key,theme)
CROSS JOIN (VALUES ('deck','Card Back'),('frame','Frame'),('badge','Badge'),('pin','Pin')) p(slot,label);

CREATE TABLE smarter_private.reward_month_sets (
 starts date PRIMARY KEY CHECK(extract(day FROM starts)=1),
 theme text NOT NULL,
 items text[] NOT NULL CHECK(cardinality(items)=4)
);
ALTER TABLE smarter_private.reward_month_sets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.reward_month_sets FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO smarter_private.reward_month_sets(starts,theme,items)
SELECT to_date('20'||substr(i.art,2,4),'YYYYMM'), min(replace(i.label,' Pin','')) FILTER(WHERE i.id LIKE '%-pin'), array_agg(i.id ORDER BY i.id)
FROM smarter_private.daily_v1_items i WHERE i.kind='Monthly Cosmetic' GROUP BY 1;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_item_slot(k text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN k IN ('arena-midnight','arena-blue','arena-cobalt','arena-ice','cosmetic-midnightdeck','cosmetic-bluesteeldeck') THEN 'deck'
 WHEN k IN ('arena-steel','arena-carbon') THEN 'felt' WHEN k IN ('arena-royal','arena-sapphire') THEN 'dealer'
 WHEN k IN ('arena-layout','arena-board') THEN 'layout' WHEN k LIKE 'shelf-%' THEN 'cabinet'
 WHEN k IN ('cosmetic-profilepin','cosmetic-positionpin') THEN 'pin' WHEN k IN ('cosmetic-positioncover','cosmetic-replaycover') THEN 'cover'
 WHEN k='cosmetic-rivercrest' THEN 'badge' WHEN k='cosmetic-crownframe' THEN 'frame'
 WHEN k ~ '^cosmetic-m[0-9]{4}-(deck|frame|badge|pin)$' THEN split_part(k,'-',3) END;
$$;

-- A date keeps the set it was earned under: the newest set for that calendar month
-- that had already started. Dates before the first set keep the original rotation.
CREATE OR REPLACE FUNCTION smarter_private.collection_set(d date) RETURNS text[]
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce((SELECT s.items FROM smarter_private.reward_month_sets s
   WHERE s.starts<=d AND extract(month FROM s.starts)=extract(month FROM d) ORDER BY s.starts DESC LIMIT 1),
  (SELECT coalesce(array_agg(id ORDER BY rank),'{}') FROM (
   SELECT id, (row_number() OVER (ORDER BY id) + extract(month FROM d)::int * 3) % 8 AS rank
   FROM smarter_private.daily_v1_items WHERE kind='Permanent Cosmetic' AND feature IS NULL AND duration_hours IS NULL
  ) entries WHERE rank < 4))
$$;

REVOKE ALL ON FUNCTION smarter_private.daily_v1_item_slot(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.collection_set(date) FROM PUBLIC, anon, authenticated, service_role;

DO $check$
BEGIN
 IF (SELECT count(*) FROM smarter_private.reward_month_sets)<>12
  OR EXISTS(SELECT FROM smarter_private.reward_month_sets s CROSS JOIN LATERAL unnest(s.items) k
   WHERE smarter_private.daily_v1_item_slot(k) IS NULL OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_items i WHERE i.id=k))
  OR EXISTS(SELECT FROM generate_series('2027-01-01'::date,'2029-12-01','1 month') m
   WHERE cardinality(smarter_private.collection_set(m::date))<>4) THEN
  RAISE EXCEPTION 'A month is missing part of its set';
 END IF;
END $check$;
COMMIT;
