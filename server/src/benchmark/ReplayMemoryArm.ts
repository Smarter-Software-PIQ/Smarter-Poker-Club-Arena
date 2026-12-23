/**
 * WHICH OPPONENT MEMORY A REPLAY DECIDED FROM (2026-12-21, PLO lead-24 worker replayaudit24).
 *
 * WHY. A live Horse decides from its own observer view: one memory per Horse and game context, gone at every engine
 * boot, median 4 hands on a person. Until 2026-12-21 every memory-on replay of the lane gave every Horse one pooled
 * memory of all people hands of the pull (median 47 hands on a person), and nothing in a grade's output said so, so a
 * verdict could not be told from the memory it rested on. Record:
 * docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md.
 *
 * RULE. A replay with history decides from the deciding Horse's own view (`per-horse`) unless the pooled memory is
 * asked for BY NAME, and the per-Horse view needs the engine's boot instants (without them a view never restarts, which
 * no live Horse has). Every output names the arm in its header line (`meta.memoryArm`), and a verdict copies it.
 */
export const REPLAY_MEMORY_ARMS = ['per-horse', 'pooled', 'off'] as const;
export type ReplayMemoryArm = (typeof REPLAY_MEMORY_ARMS)[number];

/** The arm a run uses, from what the caller asked for. Throws instead of picking a memory no live Horse holds. */
export function replayMemoryArmFor(ask: {
  /** an opponent history was given (--history) */
  history: boolean;
  /** the pooled memory was asked for by name (--pooled-memory) */
  pooled: boolean;
  /** the engine's boot instants were given */
  boots: boolean;
}): ReplayMemoryArm {
  if (!ask.history) {
    if (ask.pooled) throw new Error('--pooled-memory needs --history');
    return 'off';
  }
  if (ask.pooled) return 'pooled';
  if (!ask.boots)
    throw new Error(
      "the replay decides from the deciding Horse's own memory, which restarts at every engine boot: give the boot instants (--observer-boots <engine-boots.json>), or ask for the one pooled memory by name (--pooled-memory; no live Horse holds it)"
    );
  return 'per-horse';
}

/** The sentence every replay prints beside its arm. */
export function replayMemoryArmStatement(arm: ReplayMemoryArm): string {
  if (arm === 'per-horse')
    return "memory arm per-horse: each decision reads the deciding Horse's own observer view, restarted at every engine boot";
  if (arm === 'pooled')
    return 'memory arm POOLED: every Horse reads one memory of every history hand; no live Horse holds it';
  return 'memory arm off: no opponent memory';
}
