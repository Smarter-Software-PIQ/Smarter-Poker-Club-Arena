/** What the page painted between a decision's frame arriving and the decision being tappable. */
export type DecisionWaitFrame = {
  at: number;
  hand: string;
  faces: string[];
  flight: number;
  canAct: boolean;
};

/**
 * One line for a failure message. A machine that starves the browser paints few frames with a long gap between
 * them; slow app code paints steadily while something is still missing. The job log is all that is left of a failed
 * run (its trace is not uploaded), so the answer has to be in the message (alert 466670, 2026-12-31: 1,194 ms
 * against 1,000, and nothing to say which it was).
 */
export function describeDecisionWait(
  frames: DecisionWaitFrame[],
  arrivedAt: number | null,
  first: number,
  handLabel: string
): string {
  if (arrivedAt === null || first < 1) return 'no record of the wait';
  const waited = frames.slice(0, first + 1).filter((frame) => frame.at >= arrivedAt);
  let previous = arrivedAt;
  let longest = 0;
  for (const frame of waited) {
    longest = Math.max(longest, frame.at - previous);
    previous = frame.at;
  }
  const missing = { hand: 0, cards: 0, deal: 0, controls: 0 };
  for (const frame of waited.slice(0, -1)) {
    if (frame.hand !== handLabel) missing.hand += 1;
    else if (frame.flight > 0) missing.deal += 1;
    else if (frame.faces.length !== 5) missing.cards += 1;
    else if (!frame.canAct) missing.controls += 1;
  }
  return (
    `${waited.length} frames painted, longest gap ${longest} ms; frames still waiting for: ` +
    `hand label ${missing.hand}, deal to land ${missing.deal}, cards ${missing.cards}, controls ${missing.controls}`
  );
}
