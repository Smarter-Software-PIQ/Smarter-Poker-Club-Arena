# A Decision Record Names The Trial State It Ran Under (2026-12-26)

Record only. No decision reads it, no switch, no migration. No trial has run yet.

- A Horse decision made inside a randomised option trial stores `tr` in its decision record: the trial, whether the Horse acted on the decision made with the trial's option flipped, and whether the hand was treated.
- A decision outside a trial stores nothing; its record is unchanged.

Why: the applied state was kept for the hand only, in a receipt row written apart from the hand. A replay could not tell which decisions of a treated hand ran flipped, and a lost receipt hid a treated hand. Record: `docs/horse-root-causes.d/a-decision-record-did-not-name-the-trial-state-it-ran-under.md`.
