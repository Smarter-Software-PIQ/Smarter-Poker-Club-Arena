# Owners Name Their Club, And A New Club Shows Its First Steps (January 1, 2027)

Owner order, January 1, 2027, 10:24 AM Chicago.

## Why clubs were called "Poker Club 344050e9"

`CreateClubModal` built that name from the creation request id whenever the field was blank, kept the
field behind Customize Club (Optional), and passed it to the server as if the owner had typed it. The
server checked only the length and whether the name was taken. Eleven clubs were made that way; two are
still open, the others were closed.

## What changed

- **The screen** asks for the name first. Create Club stays unavailable, with the reason beside it, until
  a name is typed. A made-up name an older version saved in a draft is not restored.
- **The server** refuses a blank name (it already did) and the generated pattern, in the one function that
  creates a club, after the replay of a request already committed.
- **An older app on a phone** is told the generated name is not available, so its Create Club stays
  unavailable next to its own line "Rename It Under Customize Club". If it asks anyway, the refusal is
  worded so that version shows "Please choose a different name" and not "Please Try Again".
- **The two open clubs** are not renamed. Their owner sees Name Your Club on the club lobby, with the field
  there, saved through the existing settings door. That door also refuses a new blank or generated name.
- **First steps**: Invite Players, Send Chips, Start The First Game, for the owner and a co-owner of a new
  club, standalone or in a union. Each tick is `fn_club_first_steps`, one read of what happened. A send and
  a played game never leave the history and a send settles the first step, so a finished list cannot come
  back. Clubs from before the opening marker (KINGS CLUB among them) are never asked about. A failed read
  shows nothing.
- The name comes first: a club still waiting for its name shows that prompt and not the steps.
- The strip sits under Edit Lobby Design and hides nothing. As first published (#15727) it hid that button
  on a phone to save a row; the owner of a new club lost it, and the Create Club certificate failed there
  (run 53196307022). #15794 removes the rule. Measured at 393px, the strip for the steps is 84px tall and
  moves the game list down 90px; the one for the name is 126px tall.

## What stops it coming back

`tests/a-club-is-named-by-its-owner.law.test.ts` (the app and the server hold one pattern, and no app code
builds a name), `tests/unit/aNewClubIsNamedAndShownItsFirstSteps.pg.test.ts` (both migrations on real
PostgreSQL), `tests/components/clubOwnerStart.test.tsx`, `tests/create-club-phase2-hardening.test.tsx` and
`tests/unit/clubHomeOpeningChecklistMounted.phase2.test.tsx`.
