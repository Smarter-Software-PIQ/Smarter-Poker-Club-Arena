-- Borrowed Horses events-on in every club outside a union: live case passed in run 53337074633; the owner's record that counts events (#15879, 20270102082624) is installed
--
-- One row (20270102062114, 20270102073255). It turns events on for nobody: each owner does that himself.
-- @standalone-clubs: borrowed Horses exist only in a club outside a union.
-- @live-proof: (SELECT events_stage FROM smarter_private.club_horse_stage) = 'every_club'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

UPDATE smarter_private.club_horse_stage
   SET events_stage = 'every_club', moved_by = 'live case passed in run 53337074633; the owner''s record that counts events (#15879, 20270102082624) is installed', changed_at = now()
 WHERE events_stage IS DISTINCT FROM 'every_club';

COMMIT;
