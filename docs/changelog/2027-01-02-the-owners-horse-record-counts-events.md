# The Owner's Horse Record Counts Events

2027-01-02. `fn_club_horse_record` was written when borrowed Horses only sat at cash tables. Three things would have been wrong once they play events:

- A Horse that was expected at an event and never came in was counted as a visit. A visit now counts once something was lent for it.
- The fees of the events Horses filled were missing beside the rake of the hands they filled, so an owner read the loss and not what it brought. Each finished event a borrowed Horse played in now adds its fees to the rake, on the day it ended. A refunded event adds none, and the result itself is unchanged.
- A prize paid when an event ends, after the Horse that won it went out, went home on that Horse's newest visit to the club. If it had been lent there again the totals were right and the visit was not. While an event it went out of is still being played, a Horse is not chosen for that club again, at a table or in an event.

Case 13 of `scripts/ci/test-borrowed-horses-in-events-on-production-schema.py` plays one Horse that is only expected, one that comes and is sent home, and one event played to its end. On the earlier body it fails. Case 14 offers the two doors only the Horses that are out of an event still being played: neither takes one, the prize lands on the visit that earned it, and then one may come back.
