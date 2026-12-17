# 2026-12-17: a Lightning deal flies after the arrival window, from the frames it already has

## What Failed

Production Post-Deploy E2E run 49950091614 (client `fbf4a9ef`) failed
`tests/e2e/gameplay-customization-runtime.spec.ts` "only an awarded hero celebrates a published
showdown, including chops" with `page.waitForFunction: Timeout 15000ms exceeded`.

The hero celebration itself passed: the log shows the loss, small chop and sole win lines. The
case goes on to prove the published Lightning table in the same step, and the wait that timed out
is in `verifyPublishedLightning`: after hand 11 starts it waits for one painted frame holding
thirty `.deal-animation__card` nodes (five rounds for six seats). No frame ever held one. The deal
animation of that hand did not play.

The earlier failure of the same case on `789282f1` (run 49945761134) was a different error: the
build provenance read (`before: .../build-info.json`) no longer matched because a newer client had
been published. It is not this defect.

## Cause

`#13456` (Wave 4A, `09c9d2dc7`, 2026-12-16) moved the seat list handed to `DealAnimation` into a
`useMemo` in `src/pages/TablePage.tsx`. For a Lightning room that list is deliberately empty until
the snapshot on screen is the applied snapshot of the hand being presented, and the hand being
presented is `dealPresentationHandRef.current`, a ref. The memo depended on the snapshot and the
roster but could not depend on the ref, because writing a ref re-runs nothing.

A Lightning engine that waits for the new table's opponents sends `lightning_arrival_ms` with
`hand_started`, and the page starts the deal on a timer after that window. By then the snapshot
and the private cards have landed. The timer wrote the ref and re-rendered, the memo returned the
empty list it had computed while the ref still named the previous hand, and `DealAnimation` waited
for a roster the page already had until it gave up (1600 ms). The cards flew only if some later
snapshot happened to arrive inside that wait. A quiet table sends none, so players at such a table
got no deal animation, which CLAUDE.md 10.6 forbids.

A room without an arrival window was not affected: its deal starts inside the `hand_started`
handler, before the snapshot, so the memo first ran with the ref already written. That is why the
existing local browser case (no arrival window) stayed green.

The same published case passed on `b2abbe57` (run 49889923442), which already carried the memo, so
on that run a later state change fell inside the wait. Which change it was has not been identified.

## Fix

- `src/lightning/lightningTransitionMotion.ts`: the gate is a pure function,
  `lightningDealAwaitsItsRoster`, with one stable empty list, `NO_DEAL_SEATS`.
- `src/pages/TablePage.tsx`: the gate is evaluated on every render from the ref, as it was before
  `#13456`. Only the seat list itself stays memoized (on `tableState.players`), so the array handed
  to the memoized `DealAnimation` keeps a stable identity.

No test, pin or wait was loosened. The production spec is unchanged.

## What Pins It

- `tests/live-turn/lightning-hero-cards.pw.ts`, new case "a deal that waits for the arrival window
  flies with nothing sent after its snapshot": sends `hand_started` with a 420 ms window, the
  snapshot and the cards, then nothing, and requires thirty flying cards with no re-requested
  snapshot. It fails on a build without the fix (0 cards) and passes with it.
- `tests/a-lightning-deal-flies-from-the-frames-it-already-has.law.test.ts` (registered in
  `docs/laws.d/`): the gate's truth table, including that the answer changes when only the
  presented hand changes; that `TablePage` never wraps the gate in a memo; that the memoized seat
  list reads no ref; and that the browser case stays in the suite.
