# The Turn Budget Is The App's Own Wait

The required CSS Beat suite (shard 3) sometimes failed on pull requests that touched no client code: `presentation consumed at most one second of the turn after the frame arrived` (job 164301602663: 1043 ms). No product code changes here.

The figure was the wall time between a frame reaching the page and the first painted frame with a button to tap. The app sets no timer in that stretch, so all of it was how long the runner took to draw.

What the app decides is how long it makes a player wait: its holds, animation timers and animation frames. Those run on the page's clock, so the turn is now dealt with that clock stopped, and the app is given it back 50 ms at a time, one second at most. The decision has to be there by then. A slow machine is waited for and never charged; an app that holds the controls for more than a second never shows them, on any machine. Nothing else the test asserts changed, and there is no retry.

Shown in Chromium with the page slowed 25 times at the moment of the turn: the test as it was fails with the same message (5,791 ms), the new one passes with 0 ms of the app's own wait. Four small cases beside it keep that true: a hold of 800 ms is accepted, one of 1,200 ms is refused, and a machine that stands still for 1,500 ms is not charged.

What it does not see: work the app does on the processor. No figure taken on a shared runner can tell that from the runner being busy.

WebKit runs every script put on the browser context before any script put on the page, so the page's own frames and the recorder are kept on the context, before the clock is replaced. If they ever are not, the test says so within half a minute.

## A Changed Suite Runs Itself

This pull request was green with not one case of the suite it changes having run. `scripts/ci/change-tier.mjs` reads files under `tests/` as words, so a change to `tests/live-turn/` alone was "simple", and the built client is opened on full browser runs only. A fault there would have failed on the next person who changed a page. A change to one of those suites, to what they import or to their configuration now takes the full browser run; `tests/not-every-change-is-the-same.law.test.ts` reads their imports, so the list cannot fall behind. Unit and engine tests are chosen as before.

Security review: test tooling only. No database change, no money door, no permission, no secret.
