# Proposal (not adopted): how a corrected response cell would supersede the pooled one in the HVH-TRN2 audit

> **Status, recorded 2026-12-18 (lead-20 ruling of 2026-12-13): the reading "11 of 11 RobustlyPriced nodes clear" is WITHDRAWN.** An independent rebuild found 8 cleared, 3 depending and 0 not cleared on today's opponents (restricted view; 3 of 11 in the full view), and 2 cleared, 3 depending and 6 not cleared on the opponents who played the HVH48-E hands, before 2026-11-22. The table below is correct for its own window, which lies entirely after that date. No supersession follows from it. See `docs/audits/2026-12-18-closed-unmerged-horse-builds.md`, section 5. The text below is unchanged.

2026-12-11, PLO lead-19 worker bd3. A proposal for the lane lead to rule on. It changes no law, no scorer and no
authority row. Evidence: `RESULT.md` in this folder (plan hashed before judging).

## The finding it answers

The frozen HVH-TRN2 pack prices the hero's all-in from a response cell that does not read the price the all-in lays
the opener or the opener's position. Read by price and position, 545 of the 4,090 restricted-view verdicts flip (13.3%;
108 of 5,000 in the full view), the two RobustlyPriced nodes that blocked supersession of its HVH48-E row clear, and one
option's gate reading changes sign. The corrected method is stricter, not more forgiving (MISTAKE share 22.7% to 32.2%;
the BlindDefence control is confirmed more often).

## What is proposed

1. A frozen pack is never edited. A correction is a NEW derived view of the same pack, as the restricted view is:
   `HVH-TRN2.corrected-cell.nodes.jsonl` (full and restricted), produced by the pack's own tools with exactly the
   pre-registered lookup replaced, stored beside the pack with its sha256, the plan's sha256 and the table's sha256.
2. A corrected view may be cited as a Replay row only when ALL of these hold, each checked by a law:
   - the plan was hashed before the view was judged, and names one lookup and its key;
   - the unpatched pipeline reproduces the frozen pack byte for byte (it does here);
   - the measurement window holds none of the judged decisions;
   - two not-lenient controls stated in the plan pass (here: a control option's failures stay confirmed; the MISTAKE
     share does not fall);
   - the view is produced by someone who does not own an option it would unblock, or is re-run by the auditor
     (this run was made by the worker whose finding it tests: it should be repeated independently before adoption).
3. Both rows are kept. An authority doc that cites the corrected view also cites the frozen row beside it; the replay
   law reads the corrected row only where the lead's ruling names the view as the gate for that set, as it did for
   the restricted view.
4. HVH48-E is a different audit with no response cell. Its row can be superseded for an option only node by node, by
   the route already written in `docs/audits/2026-12-11-node-supersession-proposal.md`; this result supplies the
   missing piece for RobustlyPriced (11 of 11 cleared in the restricted view) but not in the full view (3 of 11).
5. Before a corrected view gates anything, close its stated limits: the same price-and-position key for the answer to
   a NON-all-in raise (the full view), a heads-up table, and a second measurement window.

## What it would mean today (for the ruling, not decided here)

- holdemTournamentBlindDefenceIsRobustlyPriced: HVH-TRN2 restricted 225 / 44 on the corrected view (211 / 52 frozen);
  its HVH48-E newly-wrong nodes clear 11 of 11 in the restricted view. Whether that lifts the HVH48-E row is the
  supersession ruling.
- holdemTournamentShortHandedBlindsReadTheOpener: 39 / 23 on the corrected view against 23 / 52 frozen. Its own real-hand
  grade failed for other reasons (it never folds heads-up); the corrected view does not change that record.
- The frozen restricted view of HVH-TRN2 should not gate a tournament option on all-in decisions alone until the
  corrected view has been repeated independently: one in eight of its verdicts depends on this cell.
