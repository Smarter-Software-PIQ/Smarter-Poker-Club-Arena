# 2026-12-28: PLO6 can follow the owner's two raise rules (default OFF)

A hand that is not the nuts does not raise the turn or river, and a draw does not raise out of position: both rules were
written for four and five cards and never ran with six, in cash or in tournaments. New option
`plo6NonNutRaiseBecomesTheCall` (default OFF, not graded) applies them to PLO6. A refused raise becomes the call, never a
fold. Nothing changes in play until it passes its test. Root cause:
`docs/horse-root-causes.d/plo6-never-had-the-two-raise-rules.md`.
