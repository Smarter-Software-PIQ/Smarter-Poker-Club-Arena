CREATE OR REPLACE FUNCTION public.fn_ca_treasury_positions()
 RETURNS TABLE(club_id uuid, ledger_balance numeric, stored_balance numeric, opening numeric, credited numeric, debited numeric, severity text, unbaselined boolean, cutover timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH cut AS (
    SELECT MIN(taken_at) AS t0 FROM public.ca_treasury_baseline
  ),
  base AS (
    SELECT b.club_id, b.opening_balance FROM public.ca_treasury_baseline b
  ),
  credits AS (
    SELECT cl.to_entity_id AS club_id, SUM(cl.amount) AS amt
      FROM public.chip_ledger cl, cut
     WHERE cl.to_type = 'club_treasury' AND cl.to_entity_id IS NOT NULL
       AND cl.created_at >= cut.t0
     GROUP BY cl.to_entity_id
  ),
  debits AS (
    SELECT cl.from_entity_id AS club_id, SUM(cl.amount) AS amt
      FROM public.chip_ledger cl, cut
     WHERE cl.from_type = 'club_treasury' AND cl.from_entity_id IS NOT NULL
       AND cl.created_at >= cut.t0
     GROUP BY cl.from_entity_id
  ),
  ids AS (
    SELECT b.club_id FROM base b
    UNION SELECT c.club_id FROM credits c
    UNION SELECT d.club_id FROM debits d
  ),
  ledger AS (
    SELECT i.club_id,
           b.opening_balance + COALESCE(c.amt, 0) - COALESCE(d.amt, 0) AS balance,
           b.opening_balance   AS opening,
           COALESCE(c.amt, 0)  AS credited,
           COALESCE(d.amt, 0)  AS debited
      FROM ids i
      LEFT JOIN base    b ON b.club_id = i.club_id
      LEFT JOIN credits c ON c.club_id = i.club_id
      LEFT JOIN debits  d ON d.club_id = i.club_id
  ),
  stored AS (
    SELECT c.id AS club_id, COALESCE(c.chip_treasury, 0) AS balance
      FROM public.clubs c
  ),
  merged AS (
    SELECT COALESCE(l.club_id, s.club_id) AS club_id,
           l.balance               AS ledger_balance,
           COALESCE(s.balance, 0)  AS stored_balance,
           l.opening               AS opening,
           COALESCE(l.credited, 0) AS credited,
           COALESCE(l.debited, 0)  AS debited
      FROM ledger l FULL OUTER JOIN stored s USING (club_id)
     WHERE (COALESCE(l.balance, 0) <> 0 OR COALESCE(s.balance, 0) <> 0)
  )
  SELECT m.club_id,
         COALESCE(m.ledger_balance, m.stored_balance),
         m.stored_balance,
         m.opening,
         m.credited,
         m.debited,
         /* A MISSING BASELINE IS NOT AN OPENING OF ZERO (2026-09-08). */
         CASE
           WHEN m.ledger_balance IS NULL                         THEN 'warn'
           WHEN ABS(m.stored_balance - m.ledger_balance) = 0     THEN 'ok'
           WHEN ABS(m.stored_balance - m.ledger_balance) <= 1.00 THEN 'warn'
           ELSE 'critical'
         END,
         (m.ledger_balance IS NULL),
         (SELECT MIN(taken_at) FROM public.ca_treasury_baseline)
    FROM merged m
   WHERE m.club_id IS NOT NULL;
$function$
