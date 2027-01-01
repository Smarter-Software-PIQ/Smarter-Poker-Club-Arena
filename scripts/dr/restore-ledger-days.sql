-- Isolated recovery target only. Recompute from legs, never the restored manifests.
-- Mirror the UTC journal encoding of public.fn_ca_ledger_day_manifest.
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT row_to_json(d)
FROM (
  SELECT created_at::date AS day, count(*) AS row_count,
         min(chain_seq) AS first_seq, max(chain_seq) AS last_seq,
         sum(amount)::text AS net_amount,
         encode(extensions.digest(
           COALESCE(string_agg(
             id::text || '|' || amount::text || '|' || from_type || ':' || COALESCE(from_entity_id::text,'') ||
             '>' || to_type || ':' || COALESCE(to_entity_id::text,'') || '|' || category || '|' ||
             extract(epoch from created_at)::text || '|' || COALESCE(row_hash,''),
             E'\n' ORDER BY created_at, id), ''), 'sha256'), 'hex') AS sha256
    FROM public.chip_ledger
   WHERE created_at < :'through'::date + 1
   GROUP BY 1 ORDER BY 1
) d;
ROLLBACK;
