# Player Management: Activity Trail (2027-01-01)

Client only. Reads `ca_member_location_trail(p_club_id, p_user_id)` (its own
migration, from the database lane); nothing is sent, saved or scheduled.

## What it does

A small **Trail** key sits beside a card's location strip (an online member)
and after a Seen line that names a last page (an offline member). It opens a
dialog listing where that member has been in the last 24 hours, newest first:
the time they arrived, the area and page (a watched table by name), and how
long they stayed. The newest row reads Here Now for an online member and Last
Page for an offline one. Empty state: "No Pages Recorded In The Last 24 Hours".

- The key is not printed for a club whose Show Where Members Are switch is off.
- The database decides who may read whose trail (the live roster's own
  audience rule). A member the viewer may not see answers no rows.
- A failed read says "The Trail Could Not Be Loaded" with Try Again; it is
  never shown as an empty trail. A database without the reader yet (PGRST202)
  answers an empty trail.
- Every member reads the same. Nothing in the answer or on the screen says
  what kind of account it is.

## Where

- `src/lib/memberLocationTrail.ts`: the one read and its parser (the database lane's file).
- `src/lib/memberTrailView.ts`: the dialog's wording.
- `src/components/club/MemberTrailDialog.tsx` + `.css`: the dialog. It wears
  the console (`SpadeConsole`) on the shared `Modal`, the way the repo's other
  read-only notices do, and draws no chrome of its own.
- `src/components/club/PlayerLiveExtras.tsx`: `PlayerTrailKey`.
- `src/components/club/PlayerCards.css`: the key. On a phone, beside a key the
  strip's small label rides above its line so the line keeps the strip's width.

## Tests

`tests/unit/memberLocationTrail.test.ts`, `tests/unit/memberTrailDialog.test.tsx`
and three cases in `tests/unit/playerManagementLiveKeys.test.tsx`.
