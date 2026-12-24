# Three referred players go under their referrers (2026-12-22)

`20261222163502_three_referred_players_go_under_their_referrers.sql`. Companion to `2026-12-22-a-join-reads-the-referrer-saved-at-signup.md`, whose fix moves no existing member.

| Player     | Now under      | Evidence                                                           |
| ---------- | -------------- | ------------------------------------------------------------------ |
| Mighty0521 | plataoplomo007 | Her account's `club_join_path` holds `?i=4D83858`, his invite code |
| ARCHIKNOCK | elzevach       | The account's `referral_player_number` is 1022644, his number      |
| leigh2775  | bubbaflex      | Owner's statement on 2026-12-22; the account holds no referrer     |

Each is moved only if still a player under the club owner with no inviter, never moved by staff, and the referrer is still an active agent.

No chips move (asserted in the file). For leigh2775 and Mighty0521 the referral is recorded and the platform's own settlement pays the standard 500 diamonds to the referrer and 100 to the new player, once. ARCHIKNOCK's settles from the account's signup record when signup is finished. Rake earned before today is not moved. Nothing is taken from anybody.

Probed on production in a rolled-back transaction before writing: three moved, chips equal before and after, both referrals completed.
