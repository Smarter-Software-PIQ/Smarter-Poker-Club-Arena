/**
 * WHICH NAMED WORK THE ENGINE'S ONE THREAD DID, AND FOR HOW LONG (2027-01-02).
 *
 * The cheap half of the event-loop hold monitor (loopHoldMonitor.ts): a section
 * wraps one synchronous piece of work and adds its own time, without the time of
 * the sections inside it, to a running total. The monitor empties the totals
 * every 50 ms and reads them only when the loop was held. It has no import, so
 * any module may name its work here without a cycle.
 *
 * Only synchronous time counts. Of an async function this times the part before
 * its first await.
 */
export const LOOP_SECTIONS = [
  'horse_turn',
  'horse_answer',
  'opponent_record',
  'hand_event',
  'hand_save_encode',
  'table_broadcast',
  'health',
  'metrics',
] as const;
export type LoopSection = (typeof LOOP_SECTIONS)[number];

const INDEX = new Map<LoopSection, number>(LOOP_SECTIONS.map((name, i) => [name, i]));
const ms = new Float64Array(LOOP_SECTIONS.length);
const runs = new Uint32Array(LOOP_SECTIONS.length);
let current = -1;
let since = 0;
let dirty = false;

/** Runs the work as this section. Returns what it returns and throws what it throws. */
export function inLoopSection<T>(section: LoopSection, work: () => T): T {
  const index = INDEX.get(section)!;
  const outer = current;
  const startedAt = performance.now();
  if (outer >= 0) ms[outer]! += startedAt - since;
  current = index;
  since = startedAt;
  runs[index]! += 1;
  dirty = true;
  try {
    return work();
  } finally {
    const endedAt = performance.now();
    ms[index]! += endedAt - since;
    current = outer;
    since = endedAt;
  }
}

export interface LoopSectionTime {
  section: LoopSection;
  ms: number;
  runs: number;
}

/** What ran since the last call, longest first, and starts again from zero. */
export function takeLoopSections(): LoopSectionTime[] {
  if (!dirty) return [];
  const out: LoopSectionTime[] = [];
  for (let i = 0; i < LOOP_SECTIONS.length; i++) {
    if (runs[i]! > 0) out.push({ section: LOOP_SECTIONS[i]!, ms: ms[i]!, runs: runs[i]! });
  }
  clearLoopSections();
  return out.sort((a, b) => b.ms - a.ms);
}

export function clearLoopSections(): void {
  if (!dirty) return;
  ms.fill(0);
  runs.fill(0);
  dirty = false;
}
