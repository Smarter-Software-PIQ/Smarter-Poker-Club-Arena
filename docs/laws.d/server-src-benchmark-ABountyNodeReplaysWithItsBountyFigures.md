# server/src/benchmark/ABountyNodeReplaysWithItsBountyFigures.law.test.ts

A replayed bounty-event node decides with its bounty figures: the live capture records the figures of a PKO, bounty or mystery event with each dealt seat's head (by seat, no ids) and reads no head outside one; stateAt installs recorded figures, installs figures rebuilt as of the decision for an older node (ReplayBountyAsOf, nothing at or after the decision), and names a node with neither missing; the grading replay refuses a missing bounty node and never runs it as a regular event.
