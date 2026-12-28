# 2026-12-27 — Micro Tasks store-safe gaps and the checkpoint early-timeout race

Hardening after the December 26-27 Micro Tasks client deliveries and the flaky
`legacyEngineCheckpointTransport` `early_timeout` scenario.

## Checkpoint early timeout

Publish of #14694 failed Client Unit Tests shard 13 on
`early_timeout: an early native timer cannot report an unspent request slice as exhausted`.
The fixture shortened every `request_timeout` wakeup by 10ms, including the
recheck timers. Under load two races appeared:

1. Inspector attach consumed most of the 500ms hang budget, so the remaining
   slice was tens of milliseconds. A loaded scheduler then delivered the
   "early" wakeup after the real deadline, the recheck never ran, and
   `earlyRequestTimerCallbacks > 1` failed. The same load could expire the
   budget before the hang wrote progress, which is the CI signature
   (`result.progress` undefined).
2. Shortening the recheck itself by another 10ms made the remaining wait a
   different race from the wall-clock deadline the production transport keeps.

The fixture now forces only the first wakeup of each request timer onto the
next turn, so the slice is still unspent, and leaves rechecks on the real
remaining delay. The transport ignores a wakeup after that request has already
settled. When the caller supplies only `workBudgetMs`, that 500ms hang slice
starts at `guardAwait`, so attach, import and census cannot exhaust it before
the hanging guard starts. The hang still never settles, and the 12s spawn
ceiling is unchanged. `attach_delay_timeout` delays inspector open past 500ms
and still requires the hang to start and then time out on that slice.

## Micro Tasks

- Store-safe mode hid install offers on the available list and still listed a
  started game or install on In Progress. Those rows are now hidden with the
  same rule.
- A started row said No Deadline Listed whenever `timeLeftWords` was missing,
  even when the feed had set `deadlineListed`. The row now says that only when
  the feed did not list a deadline.
- Launch handled a generic 403 and did not name `micro_task_fraud_blocked` the
  way start already did.
- Survey matching could be toggled before Diamonds terms were accepted.

Payment rules stay $1 = 100 Diamonds, a single reward of 5,000 or more waits
7 days, screen-out consolation stays 500 a day, and only App Store and Google
Play listing pages open externally. The Player Survey stays 1,000 Diamonds.
