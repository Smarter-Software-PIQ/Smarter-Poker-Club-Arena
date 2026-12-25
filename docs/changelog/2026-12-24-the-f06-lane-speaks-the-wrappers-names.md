# The F06 lane speaks its wrapper's names (2026-12-24)

The direct database lane for tournament hands, live since the 16:00 CST release, closed itself at the first release after
the 19:00 cutover (01:10:36Z). Four hands made their first call together. The engine sent full function names, the wrapper
knows short ones, and the engine learned that from the first refusal only: the others were read as a broken wrapper, which
closes the lane until the next restart. Tournament hands kept being dealt over the shared pool.

The engine now sends the wrapper's names from the first call, and no longer offers it `fn_f06_claim_hand_continuation`,
which the wrapper does not serve. `server/src/services/theF06LaneSpeaksTheWrappersNames.law.test.ts` compares the engine's
list with the newest migration that defines the wrapper.
