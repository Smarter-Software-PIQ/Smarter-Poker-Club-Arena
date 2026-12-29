# server/src/services/everyDealPathAwaitsWarmSharedMemoryOnHandOne.law.test.ts

Every table and Lightning hand-deal boundary (`ServerTableEngineDealing.dealHand`, including bomb-pot variant overrides, cash seat joins, SNG/Spin instant starts, and MTT moves, and `LightningHandHost.run`), plus `TournamentManager` seat creation and `executePlayerMovesOwned`, warms and bounded-awaits all required game families before `HandController.start()` while decision paths never await and `recordPacketFor` warms any unready family even when a sibling family is already ready.
