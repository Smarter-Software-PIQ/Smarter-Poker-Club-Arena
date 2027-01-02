# The Certificate Plays A Sit & Go With A Borrowed Horse

2027-01-02. `scripts/ci/standalone-club-horse-events-case.mjs` is the live proof of borrowed Horses in a standalone club's events. Until it has passed on production, `events_stage` stays at 'certification'.

- The standing test club's owner turns Horses on for events, one at a time. Two players sit down in a three-handed Sit & Go, a Horse takes the last chair with an entry the bank paid, the engine starts it, and it is played out. The whole prize is paid once, to a player or to the bank that lent the Horse.
- Another player waits alone in a second Sit & Go and a Horse joins. The owner turns Horses off: the Horse goes home with its entry, the player keeps the chair, and the owner closes the game and the player is paid back.
- The owner's result must be what the bank gained or lost, no Horse is still a member, and the limit was never passed.
- It runs in the whole certificate and in a run asked for the Horses alone, in the hours a Sit & Go may be played. Before the database part is installed it says it was not tried, which is never a pass.
- `standaloneClubHorseEventsCase.test.ts` plays it against a small club with twelve faults, one for each promise, and the case must name each of them.
