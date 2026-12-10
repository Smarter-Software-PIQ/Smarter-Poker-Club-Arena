# 2026-12-09: View Game retains its original preparation during recovery

## Cause and correction

The December 9 Post-Deploy client run 48344424736, attempt 2, recorded a View
Game click that failed when its selected table did not answer a foreground
state probe. The mux closed that table's facade and the warm-up service began
its existing recovery. The clicked request was waiting on the retired facade,
so it rejected before the replacement could acknowledge and supply state.
The lobby stayed open even though the engine process remained healthy.

The warm-up now retains the exact recovery task and the facade that started
it. The original View request can follow only that entry's two existing
foreground-state-probe recovery closes, with unchanged authentication identity
and one 15-second absolute deadline covering auth, roster and state. The
replacement still needs an acknowledged subscription and real, fresh table
state. It cannot inherit another owner's earlier proof while a roster finishes.

Cancellation removes the request's state waiter. The mounted lobby aborts its
preparation when the club/account scope ends, the page unmounts or the game
card is dismissed. A late result cannot navigate or emit an error popup for
that cancelled request. Engine refusal, supersession, roster failure and the
original deadline remain terminal for the click. A confirmed waiting-list
place is unchanged when its subsequent spectator preparation fails.

Mounted qualification found that the lobby's confirmed user ID can lag the
live account store. The request owner now includes both identities, so a
sign-out or account replacement cancels immediately while a previous lobby
read is still pending. Both boundaries failed before this correction and are
covered alongside club change, unmount and card dismissal.

The existing Must-Move entry law also reads this shared request owner. Its
two-identity source assertion rejected the stronger account scope in hosted CI.
That law now requires the club, fetched account and live account dependencies
together, while retaining its retirement and callback checks. It cannot pass
if the immediate sign-out/account-switch dependency is removed.

State can arrive before the roster. Its prepared-slot pin now belongs to the
request that is still waiting: cancellation or roster failure releases that
owner without releasing another owner's selection. This prevents a failed
fourth warm slot from blocking the next table while three real tables are
open. A successful selection stays pinned until its real table adopts it or
the existing warm-up TTL expires; a retired facade removes its listeners.

## Regression protection and delivery

`tests/table-entry-retains-recovery.law.test.ts` connects the real warm-up and
mux implementations to an isolated physical WebSocket fixture. It covers the
recorded responsive-transport recovery, silent transport replacement, original
deadline and delayed timer boundaries, account identity, cancellation,
terminal refusals and state that arrived before a delayed roster. It also
covers three occupied table slots, cancelled and failed fourth-slot
preparation, successful state adoption and two preparation owners. The mounted
lobby suite retains the consumer proof and checks late completion after
unmount, club/account changes and card dismissal.

The two targeted original-runtime cases failed on protected parent `b56be685`: the
recovering request was rejected and a failed fourth slot remained pinned. Both
sign-out and account replacement also failed before the live-account ownership
correction. The final five focused files passed all 168 assertions, including the
25 real warm-up/mux integration cases. The root TypeScript compiler passed, and
Playwright collected all 183 cases in the five modified browser specifications.
Collection is not browser execution. Ordinary submission checks, protected
publication and affected live-table/browser proof remain pending. This source
change does not identify why the original engine snapshot was missing; the
retained trace has no WebSocket frame evidence for that upstream question.

## Connected post-deploy contract repairs

The same retained post-deploy run also found eleven failed assertions across
seven browser contracts whose expectations preceded approved source changes.
This client delivery updates those contracts against the actual current owners:

- Wallet owns its five tabs and six Earn destinations after the Rewards rail
  was removed. The browser still checks those controls, route stability and
  clipping at every covered viewport.
- Settings persists `colorBlindDeck` separately and gives it visual precedence
  over the stored four-color preference. Both values and their reload behavior
  remain checked.
- Player Management is identified by its real level-one heading, while the
  other operations routes keep their positive content markers.
- The zero-balance admission witness verifies the existing local refusal makes
  no admission request, then independently verifies the authoritative RPC
  refuses that same unfunded reserved account without seating or waitlisting it.
- Madness rules live in the paired game heading and remain fully stated in its
  Details panel. The test checks both surfaces and preserves no-money calls.
- Financial consoles keep their nested shared title and actual chrome skin.
  The read-only request certificate admits the existing STABLE monthly P&L
  reader, while its delivery writer remains excluded.
- Streamlined filter text is measured against its actual painted button,
  including clipping ancestors and icon overlap. Legacy art keeps its own face.

The strict four-game spectator scenario remains unchanged. These corrections
preserve the current production behavior instead of restoring older UI rules.
The real browser verification remains required after protected publication.
