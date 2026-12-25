# The cash roster keeps its turn after a slow rebuy

At 22:20 UTC on December 20, hand 62990841 had a departure requested
42 ms before the hand ended. Rebuy funding took 5,563 ms and the presentation
lasted 5,250 ms. Settlement reached the departure after the presentation
state had been cleared. The presentation check alone could no longer
identify the next deal as a competing reader. The sweep spent 1,500 ms on
a 3,986 ms cash-out. The next manifest waited on the table row and took
another 2,458 ms. The receipt landed 13 ms before the manifest. This is
the same lock conflict described in #13771 through a different caller.

ServerTableEngineSettlement now hands an eligible, durable pending exit to
the next deal even after presentation ends. The occupancy stays blocked for
moves. ServerTableEngineBase distinguishes a settlement-only hold so the
ordinary mid-hand announcement is never repeated. ServerTableEngineDealing
starts the exit's bounded wait at preparation, since a rebuy decision or
prior settlement may have consumed the whole rest. The manifest reply,
end of this attempt or existing 1,500 ms cash-out budget releases the
exit. None adds a sleep to the hand. The ordinary sweep still owns a paused
table, an unknown mode, a short roster or an already started exit.

ALeavingSeatsCashOutDoesNotHoldTheDeal.law.test.ts reproduced five
failures on a7bd5e3a78. The tests cover the observed timing, a nearly
expired rest, a full rebuy decision, both cluster modes, one payment,
one chair teardown and no duplicate announcement. They also cover
withdrawal, replacement, loss of authority and a missing manifest.
No database lock, funding proof, rebuy window or alert threshold changed.
The hand still waits for every required stack update and the exact roster.
