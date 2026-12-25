# "+" opens the game lobby, and a live seat always comes back

Dan, 2026-12-24. Two rulings, client only.

**"+"** opened a Quick Join sheet of similar games. It now opens the lobby tab
at once; running tables stay mounted. The sheet, its three ranking modules, its
styles and its tests are removed. This supersedes the 2026-10-04 ruling that "+"
from a tournament table offers more tournaments.

**A live seat needed an app restart to come back.** Causes, all in
`MultiTablePage`:

1. `TABLE_LEFT` put the table on `voluntarilyLeftTablesRef`, and only the seat
   row disappearing took it off. The tab's X emits `TABLE_LEFT` with seat 0 when
   the felt has not yet learned the hero's seat, so a live seat was marked as left
   and hidden until the page reloaded.
2. `CLOSE_TABLE_TAB` without a leave dropped the tab and asked nothing.
3. Arriving at a lobby page did not re-read seats; only mount, reconnect and
   refocus did. A failed read was not asked again.
4. Lobby and hub pages used up the four slots, so a live seat could be refused.

Now the seat row decides (`src/lib/liveSeatReturn.ts`): `leave_pending` keeps a
real mid-hand leave closed, a short settling time covers a release on its way to
the database, and otherwise the tab returns. Nothing moves the player: the pill
appears and they tap it. No seat, chip or engine behaviour changes.
