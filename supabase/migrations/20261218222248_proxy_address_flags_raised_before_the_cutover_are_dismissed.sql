-- THE SAME FALSE FLAGS, FROM THE INSTALL TO THE CUTOVER (2026-12-18)
--
-- 20261218145753 dismissed every same-IP flag raised on our own proxy's
-- address, at 1:10 PM Central. The engine fix it ships with (#13678,
-- server/src/transport/trustedProxyPeer.ts) is not serving until the next
-- cutover, so the engine kept recording one address for everybody and filed
-- more. This is the same statement with the same evidence rule, run once for
-- that gap: a flag is dismissed only when every address recorded for that
-- player up to the flag was the proxy's own. A flag raised on a real address
-- after the cutover is untouched.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.anti_cheat_flags f WHERE f.flag_type = 'ip_conflict' AND f.status = 'open' AND f.created_at >= timestamptz '2026-12-18 19:00:00+00' AND f.created_at < timestamptz '2026-12-18 22:20:00+00')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

UPDATE public.anti_cheat_flags f
   SET status = 'dismissed',
       reviewed_at = now(),
       review_notes = 'Dismissed 2026-12-18: the shared address was our own proxy (172.17.0.1), recorded for every player from 2026-12-12 to 2026-12-18. It says nothing about these players.'
 WHERE f.flag_type = 'ip_conflict'
   AND f.status = 'open'
   AND f.reason LIKE '[realtime-collusion:same\_ip:%'
   AND f.created_at >= timestamptz '2026-12-13 01:01:00+00'
   AND EXISTS (SELECT 1 FROM public.action_audit_logs a
                WHERE a.user_id = f.player_id AND a.action_type = 'engine_ws_connect'
                  AND a.created_at >= timestamptz '2026-12-13 01:01:00+00'
                  AND a.created_at <= f.created_at + interval '1 minute'
                  AND a.ip_address = '::ffff:172.17.0.1')
   AND NOT EXISTS (SELECT 1 FROM public.action_audit_logs a
                WHERE a.user_id = f.player_id AND a.action_type = 'engine_ws_connect'
                  AND a.created_at >= timestamptz '2026-12-13 01:01:00+00'
                  AND a.created_at <= f.created_at + interval '1 minute'
                  AND a.ip_address IS DISTINCT FROM '::ffff:172.17.0.1');

COMMIT;
