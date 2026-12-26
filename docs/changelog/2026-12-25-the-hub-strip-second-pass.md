# The Hub strip, second pass

- **Club**: the seat held now and the last tournament entered count as play. Only seats that ended with chips were counted, so a player seated for the first time, one who busted and one who only plays tournaments were shown an older club.
- **Tournament**: an event keeps status REGISTERING while late entry is open, so a player already in it was told it was only starting. Their own state decides now. Bagged events are kept.
- **Cash outs**: the count follows the decision card's rule, and says whether the viewer manages the club. The agent dashboard opens on its cash out queue when asked (`?tab=cashouts`).
- **High Inactivity**: every page of the roster is read, because a seated member can sort behind absent ones. A failed count no longer hides the other advice.
- **Approved members**: four functions asked `club_members` for `active` alone. Production holds 5 people and 494 horses stored as `approved`. Private tournaments and tables keep their `active` only rule, which the engine tests on purpose.

## Why it broke

The strip's facts were each taken from the first record that seemed to hold them: a seat's exit log for "where you play", a tournament's status for "are you playing". Both miss the present moment. The guards were text checks that a different quote mark or a constant could pass; the activity law now reads the whole file, and four such forms were tried against it and refused.

## The March 15 memberships

On the owner's instruction (2026-12-25), Mason and johnny were removed from The Felt Society through `fn_club_set_member_role` and `fn_member_leave_to_treasury`. johnny's 1,027.31 chips returned to that club's bank (ledger entry `leave_club_chip_return`); his agent record is suspended. Both keep KINGS CLUB.
