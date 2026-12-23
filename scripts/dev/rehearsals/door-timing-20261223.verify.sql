-- Draft timing probe (2026-12-23): the door with pg_proc analyzed first. Not for merge.
SELECT step, round(extract(epoch FROM at - lag(at) OVER (ORDER BY at))*1000) AS ms_since_previous FROM public.zz_door_timing ORDER BY at;
SELECT 'pg_proc last analyzed before the door' AS q, last_analyze, last_autoanalyze, n_mod_since_analyze FROM pg_stat_sys_tables WHERE relname = 'pg_proc';
SELECT 'VERIFY PASSED timing probe' AS done;
