# A rebuilt tournament records its knockouts before it is rebuilt again

On December 31 the Nightly 35K (83 tables) was rebuilt over and over. When a knockout waits two minutes, the engine hands the whole event to a new manager. A new manager for 83 tables needed about four minutes before it could record a knockout, so it was replaced first. No knockout was recorded from 02:56Z, and the platform dealt about 40% fewer hands.

An event handed on for this reason now gets the existing ten-minute ceiling until its new manager records a knockout. The first hand-off still comes at two minutes. If the hand-off did not help, one critical alert names the event.

Not proven: the engine log was not reachable, so the two-minute trigger is inferred from the database calls of each manager. Why the first stall began at 02:45Z is not known.
