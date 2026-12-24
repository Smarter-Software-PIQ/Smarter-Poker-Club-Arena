# The shared opponent read (2026-12-22, PLO/NLH strategy lane, adapt25)

Infrastructure only: no Horse decision changes.

- New: `server/src/engine/opponentKnowledge/` (the declared read, the decision-time adapter, `consumers.d`).
- New record field `kh` on every Horse decision: the lifetime hands the platform held on each live opponent, by seat.
- Laws: `aDecisionNeverReadsAThinnerRecordThanThePlatformHolds`, `aDecisionRecordSaysWhatThePlatformHeld`.
- Why, numbers and limits: `docs/horse-root-causes.d/a-decision-read-a-thinner-record-than-the-platform-held.md`,
  guide `docs/HORSE-SHARED-OPPONENT-READ.md`.
