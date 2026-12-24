# A Hand Of Before The Boot That Is Told Again Is Counted Once (2026-12-24)

PLO/NLH Strategy lane, lead-25, worker fix28. Option `opponentMemoryCountsEveryHand`, default OFF: no live decision changes with this merge.

- **Wrong:** with the option on, a hand with no person played before a worker's boot and told to that worker again after it was in the Hold'em bet record twice: in the layer the boot built and in the live record (37 against 32 in the joint test of the two memory options). Found before the option was ever switched on.
- **Why:** the boot layer asked the live record which hands it held; the live record never asked the layer. The hands that complete around a boot are read by the boot and delivered live as well.
- **Change:** the two stores never hold the same hand. The live record learns as it does today; the layer gives the hand up, whole, when the live record learns it, and at commit for a hand learned while the layer was being built.
- **Test:** `aHandTheBootLayerHoldsIsCountedOnceWhenToldAgain.law.test.ts`; `theTwoMemoryOptionsTogether.law.test.ts` part D now claims the bet record.
- **Detail:** `docs/horse-root-causes.d/a-boot-layer-and-its-live-learner-did-not-share-a-hands-identity.md`.
