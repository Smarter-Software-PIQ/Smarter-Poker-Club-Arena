# The live proof taps as a finger does (2027-01-01)

The first iPhone run of the Private Match Waiting Page Proof (run 53137167652)
could not press Close And Refund: "`<html>` intercepts pointer events", for 30
seconds, over a button that the picture shows inside the screen.

No part of the page is dead. On an upright phone every table page is laid out
600 px wide and shown at about 0.65 (`useTableEnvironment.ts`, since
2026-10-26). Playwright works out the middle of the button in layout px, here
(300, 953). Its WebKit takes that point as screen px and divides by the scale
again, so the touch went to (462, 1466), below the page. A touch on the place
where the button is drawn, (195, 619), presses it. Chromium takes layout px, so
its run passed.

- `scripts/ci/finger-tap.mjs` taps where the button is drawn, and refuses a
  button that something else covers. The live proof uses it.
- `tests/e2e/css/every-button-of-the-waiting-page-takes-a-tap.spec.ts` touches
  the whole page from top to bottom and taps every button, in Chromium and
  WebKit, at 568, 664, 740, 844 and 932 px. It closes the match with the live
  proof's own press.
- A change to a script that a browser case imports now runs the browser cases
  (`classify-ci-changes.mjs`). A change to the tap alone ran none.

No player screen changed.
