# An Owner Brings Back A Player He Removed (2027-01-02)

**What happened.** Removing a player keeps his membership, agent, notes and record and marks it departed. Only the
player could undo it, by joining again. The member panel (Club Dashboard, Players) made it worse: it asked for every
membership row, so a removed player stayed in the list as an ordinary member and everybody who ever left was counted.
On a phone its Ban and Remove keys were off the side of the row.

**What changed.**

- `fn_bring_back_club_member`: club staff bring back a player club staff removed. The same row, so the same role,
  agent, nickname, notes, rates and joining date, and the status he had (a banned player comes back banned). A player
  who left by himself comes back only by himself. The club limit, the club's paid capacity and a closed club still
  refuse, in words. It moves no chips.
- The panel lists members as members and the players staff removed under Removed Players, each with one key, Bring Back.
  No question is asked: it can be removed again.
- The panel fits a phone.

**How it cannot come back.** `tests/unit/anOwnerBringsBackARemovedPlayer.pg.test.ts` runs every path on PostgreSQL;
`tests/components/aRemovedPlayerCanBeBroughtBack.test.tsx` fails if a removed player is listed or counted as a member,
or has no way back.
