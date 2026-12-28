import { ALL_IN_SQUEEZE_CEILING_MS } from '../../config/handCompletionSpec';

export const riverDurations = {
  Quick: Math.min(3000, ALL_IN_SQUEEZE_CEILING_MS),
  Standard: ALL_IN_SQUEEZE_CEILING_MS,
  Dramatic: ALL_IN_SQUEEZE_CEILING_MS,
  Instant: 0,
};
export type RiverOptions = {
  speed: keyof typeof riverDurations;
  edge: 'left' | 'right';
  sound: boolean;
  vibration: boolean;
  guide: boolean;
};
const defaults: RiverOptions = {
  speed: 'Standard',
  edge: 'left',
  sound: true,
  vibration: true,
  guide: true,
};
function key(table?: string) {
  return 'arena.river.v1.' + (table || 'default');
}
export function readRiverOptions(table?: string): RiverOptions {
  try {
    const input = JSON.parse(
      localStorage.getItem(key(table)) ?? localStorage.getItem(key()) ?? '{}'
    );
    return {
      speed:
        typeof input.speed === 'string' &&
        Object.prototype.hasOwnProperty.call(riverDurations, input.speed)
          ? input.speed
          : defaults.speed,
      edge: input.edge === 'right' ? 'right' : 'left',
      sound: input.sound !== false,
      vibration: input.vibration !== false,
      guide: input.guide !== false,
    };
  } catch {
    return { ...defaults };
  }
}
export function saveRiverOptions(options: RiverOptions, table?: string) {
  try {
    localStorage.setItem(key(table), JSON.stringify(options));
    return true;
  } catch {
    return false;
  }
}
