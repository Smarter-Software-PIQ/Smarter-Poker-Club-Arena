const LOOP_SECTIONS = [
  "horse_turn",
  "horse_answer",
  "opponent_record",
  "hand_event",
  "hand_save_encode",
  "table_broadcast",
  "health",
  "metrics"
];
const INDEX = new Map(LOOP_SECTIONS.map((name, i) => [name, i]));
const ms = new Float64Array(LOOP_SECTIONS.length);
const runs = new Uint32Array(LOOP_SECTIONS.length);
let current = -1;
let since = 0;
let dirty = false;
function inLoopSection(section, work) {
  const index = INDEX.get(section);
  const outer = current;
  const startedAt = performance.now();
  if (outer >= 0) ms[outer] += startedAt - since;
  current = index;
  since = startedAt;
  runs[index] += 1;
  dirty = true;
  try {
    return work();
  } finally {
    const endedAt = performance.now();
    ms[index] += endedAt - since;
    current = outer;
    since = endedAt;
  }
}
function takeLoopSections() {
  if (!dirty) return [];
  const out = [];
  for (let i = 0; i < LOOP_SECTIONS.length; i++) {
    if (runs[i] > 0) out.push({ section: LOOP_SECTIONS[i], ms: ms[i], runs: runs[i] });
  }
  clearLoopSections();
  return out.sort((a, b) => b.ms - a.ms);
}
function clearLoopSections() {
  if (!dirty) return;
  ms.fill(0);
  runs.fill(0);
  dirty = false;
}
export {
  LOOP_SECTIONS,
  clearLoopSections,
  inLoopSection,
  takeLoopSections
};
