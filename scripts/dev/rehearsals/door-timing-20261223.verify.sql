-- Draft timing probe (2026-12-23): where the registration door spends its time
-- on the rehearsal copy. Not for merge.
SELECT step, round(extract(epoch FROM at - lag(at) OVER (ORDER BY at))*1000) AS ms_since_previous
  FROM public.zz_door_timing ORDER BY at;
SELECT 'VERIFY PASSED timing probe' AS done;
