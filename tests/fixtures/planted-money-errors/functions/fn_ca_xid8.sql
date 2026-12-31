CREATE OR REPLACE FUNCTION public.fn_ca_xid8(p_xmin xid)
 RETURNS xid8
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  /* RESTORED AGAINST XMAX, NOT XMIN (2026-10-02, 20261002170824). Every
     tuple the calling statement can see has an xmin below its snapshot's
     xmax, so the epoch of xmax is the epoch of any xmin below its low 32
     bits, and the one before for any xmin above them (the counter wrapped
     since). Against xmin, every xid newer than the oldest running
     transaction came back as "the future" in epoch 0 and as one epoch too
     old after a wraparound. */
  WITH cur AS (
    SELECT pg_snapshot_xmax(pg_current_snapshot())::text::bigint AS cur64
  ), parts AS (
    SELECT cur64 >> 32 AS epoch, cur64 & 4294967295 AS cur32, p_xmin::text::bigint AS x FROM cur
  )
  SELECT CASE
           /* bootstrap / frozen sentinel: older than everything */
           WHEN x < 3 THEN x
           WHEN x < cur32 THEN (epoch << 32) + x
           /* at or past xmax with no earlier epoch: not yet visible, as it is */
           WHEN epoch = 0 THEN x
           ELSE ((epoch - 1) << 32) + x
         END::text::xid8
    FROM parts;
$function$
