# server/src/services/supabase/aSlowBackgroundSourceDoesNotTakeEverySlot.law.test.ts

While another background sweep source is waiting, a source already holding half of the four background database slots is passed over so the other source's oldest waiter goes first (plain FIFO when every waiting source is over its share), and a parked call that runs out its deadline is logged with the sources holding the slots (four unexplained park time-outs between 07:05 and 07:16 Chicago on 2026-12-17, during the post-cutover sweep burst and a 169 s rakeback recompute).
