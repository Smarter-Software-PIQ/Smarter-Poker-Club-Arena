# An Automatic Sign-Up Denial Is Judged Again When Something New Is Known

**What a player met.** On January 1 a woman signed up on a friend's phone. Before she opened Poker Arena
on her own phone, the free 25 chips were denied: "same device as an existing account". At 9:00 AM Chicago she opened it on her
own phone with her own verified number, and nothing changed. She wrote to us: "why am I flagged".

**Why.** Dan's rule of January 1 is that a player with their own phone and number is never flagged. The sign-up gate
follows it, but is asked once, at the first try, and its denial is final. The denials standing that morning were cleared
by hand in 20270101081500, with no way for the live path to do the same. So which phone came first decided.

**What changed.** A device never seen for a player, or a number verified just now, makes the same gate answer again. An
ordinary open does not. Only a denial the automatic rule wrote can change, only for the nine reasons an own phone
answers, and only when the gate says yes in full. The approval records what was new, the rules on file and the old
denial. The chips come through the normal door, once, within the offer's dates.

**What it could reopen.** Six automatic denials stood on January 2: five verified numbers, one account for each; nobody
they were matched with is matched twice. At most five accounts and 125 chips. One meets the rule today.

**What keeps it from coming back.** `tests/unit/ownPhoneOwnNumberIsNeverFlagged.pg.test.ts` replays her morning on
PostgreSQL: denied, own phone, still denied before the migration, cleared and paid once after it. A VoIP number, a
decision made by a person, a chip dump, and the same phone on another network all stay as they were.
