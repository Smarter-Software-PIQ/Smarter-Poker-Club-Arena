-- FLAGS RAISED ON OUR OWN PROXY'S ADDRESS ARE NOT EVIDENCE (2026-12-18)
--
-- From 2026-12-12 7:01 PM Central the engine recorded every socket as
-- ::ffff:172.17.0.1, the Docker gateway in front of it (#13288). The real-time
-- integrity guard compares addresses, so any two people at one table "shared
-- an IP": 273 open ip_conflict flags against real players, and not one
-- ip_conflict flag before that minute. The engine fix ships in the same pull
-- request (server/src/transport/trustedProxyPeer.ts).
--
-- A flag is dismissed only when every address the engine recorded for that
-- player between the regression and the flag was the proxy's own. Nothing is
-- deleted: each row keeps its reason and says why it was dismissed, so a pair
-- that really shares a connection is flagged again on a real address.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.anti_cheat_flags f WHERE f.flag_type = 'ip_conflict' AND f.status = 'open' AND f.created_at >= timestamptz '2026-12-13 01:01:00+00' AND f.created_at < timestamptz '2026-12-18 12:00:00+00')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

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
