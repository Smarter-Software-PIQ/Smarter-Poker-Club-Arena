# server/src/engine/CashBetweenHandsHardening.law.test.ts

Cash and Lightning tables allocate hand numbers from the process-wide batch pool, cash showdown holds always pre-allocate at the tail, and IntegrityFeed periodic scoring yields to the event loop in bounded chunks.
