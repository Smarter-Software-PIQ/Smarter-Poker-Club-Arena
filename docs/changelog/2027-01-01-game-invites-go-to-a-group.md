# Game invites go to a group and say what happened (2027-01-01)

Dan, 2027-01-01: "GO AHEAD AND FULLY BUILD, FIX AND ENHANCE ALL OF THESE".

**Measured.** In nine days 75 of 83 invite pushes had no device to go to, and in 30 days 11 of 35
tournament invites led to a registration. The sender was told "Sent" either way.

**Database only; the popup that uses it is the next pull request.** `20270101224157`:

- `fn_send_game_invites`: one tap, one game, up to 100 players, with one answer for each. Limits: 200
  invites a sender and 6 a recipient in ten minutes, one a minute to the same player for the same game.
  `seen_later` counts those neither online nor on a device with alerts on. No player is named by it.
- `fn_send_game_invite` keeps its old answers and now goes through the same path. A player already in
  the game is not invited to it.
- `fn_game_invite_contacts`: the whole upline and downline of the sender's own club, friends and
  clubmates the game is open to, who is online, and what became of the last invite. One read, for cash
  and Lightning as well as tournaments.
- `fn_game_invite_results`: what the sender's own invites brought, by player.

An invite still reaches only people in the game's club (`game_invite_may_reach`, and the shared
delivery guard after it). Nothing here reads whether an account is a Horse.

Proof: `tests/unit/gameInvitesReachAGroup.pg.test.ts` installs the production doors and this file in
a real PostgreSQL and checks every answer, limit and grant.
