# One invite popup for every game, and invites that arrive (2027-01-01)

Dan, 2027-01-01: "INVITE LINKS FOR SIT N GO'S AND SPINS IS NOT WORKING, IT JUST SILENTLY FAILS",
then "FULLY BUILD, FIX AND ENHANCE ALL OF THESE ... THEN HARDEN EACH AND EVERY ONE OF THE ISSUES".

## Why it broke, and what stops each one now

| What a player saw                                                | Why                                                                                                                                               | What changed                                                                  | What fails if it comes back                                                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Invite on a Sit N Go did nothing                                 | The card's body row lay over the heading row the button is in, so the tap went to the row                                                         | The row lets taps through where it overlaps                                   | A finger on every button of every lobby card, in Chromium and WebKit, on every pull request |
| The page went blurry with no popup                               | A shared popup rule written for panels set `position: relative` on a modal dialog, so it opened at the top of the document, off a scrolled screen | Modal dialogs stay fixed after that rule; the page dims and is not blurred    | The same test checks the popup is on the screen and the page did not scroll                 |
| Nothing said when a share was closed                             | Every button had its own share code and each ignored "cancelled"; messages were toasts, which sit behind a modal dialog                           | One popup, one sentence for every outcome, said inside the popup              | Law: no Invite button may call the share sheet itself                                       |
| The popup could vanish while in use                              | It was part of the lobby row, and a game that fills leaves the list                                                                               | The lobby owns one popup, outside its rows                                    | Law: one launcher in LobbyTable                                                             |
| "Sent", but nobody saw it                                        | 75 of 83 invite pushes had no device to go to, and the sender was not told                                                                        | The sender is told how many are away with alerts off; players here get a card | Service and component tests                                                                 |
| On a short phone the popup's X could not be reached              | The popup was centred by `align-items`, which puts the top of anything taller than the screen where no scroll goes                                | The shell centres itself with margins                                         | The tap test closes it on a 480px tall screen                                               |
| "Satellite" printed over the game's name on every satellite card | Two labels were given the same spot                                                                                                               | The second label is gone; the title already says Satellite                    | The tap test reads every word on every card at six widths for overlaps                      |

Unit tests passed through all of this because they press a button by calling it. Nothing touched the
page where a finger would.

## What is new

- Invite on a tournament, a cash game, a Lightning room, a Spin, a Sit N Go and at the table opens one
  popup: share the link, or Share With Player. Upline, downline, friends and clubmates, for every game.
  The seat-holding popup puts sharing first and the seat below it.
- Invite one player, the players chosen, or everyone online (100 at a tap). Players invited lately come
  first. Rows say Invited, Seen or In This Game.
- A player who is online gets a card with Join and Not Now. Join never takes a running table off the
  screen: a tournament opens in the lobby tab beside it.
- Alerts are offered when an invite was just missed or answered (`game_invite`, in the shared cool-down).
- Invite Them Back on a Spin or Sit N Go result. A heads-up result keeps its own rematch.
- Your Game Invites on the agent pages: sent, opened, joined, hands played, player by player.
- The table menu's Invite Online Friend row is gone: Invite To Game now opens the same popup.

The white search field is the approved Design A for every search in the arena and was left alone.

The old layout test for lobby cards measured a card design that had been retired, so it always failed,
and no GitHub job ran it, so nobody saw. It is replaced by the last check above, in a job that runs.
