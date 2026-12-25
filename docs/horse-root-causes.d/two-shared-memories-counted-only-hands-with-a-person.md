---
group: Opponent Memory
options: [opponentMemoryCountsEveryHand]
guards: [server/src/engine/opponentMemoryCountsEveryHand.law.test.ts]
---

### Two Shared Memories Counted Only Hands With A Person (opponentMemoryCountsEveryHand, lead-24 adapt26, 2026-12-22, ships dark)

- Symptom: between Horses, a heads-up river bet in Hold'em cash was answered on people's average instead of on what that bettor had been shown to bet, most of all in the first hours after each three-hourly cutover (rivercall25: a complete own record turns 140 of 835 folds of top pair or better into calls); and the style read had no raise signal in games few people play.
- Why and how it got there. The boot rebuild (#7734, 2026-10-22) reads `has_human` hands only, for the maniac read, which is null for a Horse. On 2026-11-13 (style read) and 2026-11-27 (Hold'em bet record) two reads that are NOT null for a Horse were rebuilt from "the same rows this replay already reads", and the live style learner was given the same condition so that live and boot would agree. The reason that made the filter harmless was never re-checked for the new readers. `the-boot-rebuild-forgets-horses` (styleA23) and `the-bettor-record-forgot-most-of-a-bettor-at-every-boot` (plo-horsebettor) found the same defect in two sibling records; the Hold'em record and the reference were not in either list.
- Fix (behind the option, default OFF): the hands left out are loaded into a layer beside each memory and added at read time (`services/HorseEveryHandBoot.ts`, `HorseHoldemBetRead` every-hand layer, `HorseMind` reference of the other hands). Off, nothing is read or kept.
- Guard: the law plays the same hands with and without a person dealt in and requires the same record cell by cell, once per hand; a person's record must not move; off, the arming must read nothing.
- Gap (open): the live and boot conditions stay in the source for the option's off arm; when the option is graded and switched on for good, delete them. The durable own-record rows (`enqueueOwnRecordRows`) are still written only for hands with a person: both options that read them are off, and writing the rest is about 88,000 hands a day, a production write that needs its own decision. The style reference seed is the newest 12,000 hands, not 72 hours. A read rebuilt from another read's rows must name why its players are all in them: no check enforces that yet.
