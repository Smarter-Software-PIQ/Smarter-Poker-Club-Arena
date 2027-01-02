# The Owner's Horse Record Counts Events

2027-01-02. `fn_club_horse_record` was written when borrowed Horses only sat at cash tables. Two things would have been wrong once they play events:

- A Horse that was expected at an event and never came in was counted as a visit. A visit now counts once something was lent for it.
- The fees of the events Horses filled were missing beside the rake of the hands they filled, so an owner read the loss and not what it brought. Each finished event a borrowed Horse played in now adds its fees to the rake, on the day it ended. A refunded event adds none, and the result itself is unchanged.

Case 13 of `scripts/ci/test-borrowed-horses-in-events-on-production-schema.py` plays one Horse that is only expected, one that comes and is sent home, and one event played to its end. On the earlier body it fails.
