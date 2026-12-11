# The audited-decision scorer counts the nodes the harness refused, instead of stopping on them

2026-12-10, PLO lead-17 worker nlh-evidence.

## What was wrong

Two Hold'em tournament options (holdemTournamentBlindDefenceIsPriced, holdemTournamentRejamCallReadsPrecomputedRange)
were recorded as "Replay: NOT RUN (the committed audited-decision scorer has no tournament adapter)". That reason was
not right: the audited NLH tournament set exists (HVH48-E, auditor E, Hold'em tournaments vs people, 10,937 audited
decisions placed by server/scripts/hvh48-audit-nodes.py, 5,356 with the Horse's own cards) and the replay harness
(server/scripts/audited-node-option-replay.ts) re-decides tournament nodes at their recorded public state; several
tournament options carry run rows on it (holdemTournamentAllInCallIsPriced, nashCallVsJam).

What was really missing: since #13069 (2026-12-10) the harness writes a node of a PKO, bounty or mystery event whose
bounty figures it cannot rebuild as a line with `refused: "bounty_figures_missing"` and no arms (replayed without them
it would run as a regular event). The scorer's parseReplayFile threw on any line without arms ("needs hand, seat,
street, k and arms"), so a tournament replay that touched one such node could not be scored at all. On HVH48-E with
the bounty figures rebuilt as of each decision, 200 of 5,356 nodes are refused; the scorer stopped at the first.

## The fix

- `parseReplayFile` reads a refused line apart (`ReplayFile.refused`: the node and its reason). A refused line that
  also carries arms, has no reason or no node is malformed and still stops the scorer.
- A refused node is not a replay row: it counts as not replayed and is never scored (it cannot be fixed or newly
  wrong). `harnessRefusals` counts them per reason, and how many carry an audited decision; the CLI prints that line and
  exits 1 when a node is both refused and replayed.
- The Replay row format is unchanged: refused nodes already show in "replayed X of Y".

Tests: server/src/benchmark/AuditedDecisionReplay.test.ts ("a node the harness refused ...").
