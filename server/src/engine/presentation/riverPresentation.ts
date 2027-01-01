import { ALL_IN_SQUEEZE_CEILING_MS } from '../../config/handCompletionSpec.js';

// Keep no cards or chip amounts. Only the tabled claimants are public.
// If there was no earlier street (recovery), do not issue a fresh clock.
export function createRiverPresentation(hand: number) {
  let earlierStreet = false;
  let deadline: number | undefined;
  let fields: string[][] | undefined;
  return {
    hand,
    observe(count: number, live: () => { amount: number; eligiblePlayers: string[] }[]) {
      if (count < 5) earlierStreet = true;
      if (count === 5 && deadline === undefined)
        deadline = earlierStreet ? Date.now() + ALL_IN_SQUEEZE_CEILING_MS : 0;
      if (count !== 4 || fields !== undefined) return;
      try {
        fields = live()
          .filter((p) => p.amount > 0 && p.eligiblePlayers.length > 1)
          .map((p) => [...p.eligiblePlayers]);
      } catch {
        // Incomplete contributions use the conservative all-subsets proof.
        fields = [];
      }
    },
    fields(current: number, count: number) {
      if (current !== hand || (count !== 4 && count !== 5)) return {};
      return {
        ...(fields?.length ? { river_claimants: fields } : {}),
        ...(count === 5 ? { river_deadline_ms: deadline ?? 0 } : {}),
      };
    },
  };
}
