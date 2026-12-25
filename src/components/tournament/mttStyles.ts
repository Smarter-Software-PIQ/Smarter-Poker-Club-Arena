import type { CSSProperties } from 'react';
import { artworkAccents, type MttArtworkDraft } from '../../lib/mttArtworkDraft';

export const collections = [
  ['Daily', 15],
  ['Nightly', 15],
  ['Free Buy', 12],
  ['Championship', 3],
  ['Mystery', 12],
  ['Championship', 3],
  ['Knockout', 10],
  ['Deep Stack', 10],
  ['Turbo', 10],
  ['Hyper', 8],
  ['Major', 12],
  ['High Roller', 10],
  ['Omaha', 10],
  ['Rebuy', 8],
  ['Satellite', 8],
  ['Championship', 4],
] as const;
export const categories = collections.flatMap(([name, count]) => Array<string>(count).fill(name));
export function sceneSeed(value: string) {
  return Array.from(value).reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 0);
}
export function eventClock(t: Record<string, unknown>) {
  const start = t.start_time ?? t.startsAt ?? t.startTime;
  const date =
    start instanceof Date
      ? start
      : typeof start === 'number'
        ? new Date(start)
        : new Date(String(start ?? ''));
  if (!Number.isFinite(date.getTime())) return null;
  return date;
}
export function sceneStyle(art: MttArtworkDraft, date: Date | null, status: string) {
  const frame = art.frame ?? 1,
    light = art.light ?? 1,
    face = (art.typeface ?? 1) - 1;
  const tone = art.accent
    ? artworkAccents[art.accent]
    : status === 'completed' || status === 'final_table'
      ? '#ffd680'
      : status === 'late_reg'
        ? '#efab59'
        : '#a9d9ff';
  return {
    '--scene-tone': tone,
    '--scene-focus': (art.focal ?? 32) + '%',
    '--scene-scale': (art.scale ?? 100) / 100,
    '--scene-font': [
      'Arial, sans-serif',
      'Georgia, serif',
      'Impact, fantasy',
      'Verdana, sans-serif',
      'Trebuchet MS, sans-serif',
    ][face % 5],
    '--scene-weight': [1000, 800, 700][Math.floor(face / 5)],
    '--scene-lean': face < 5 ? 'italic' : 'normal',
    '--scene-bevel': ((frame * 47) % 180) + 'deg',
    '--scene-corner': 4 + (frame % 5) * 3 + 'px',
    '--scene-x': (light % 5) * 20 + 10 + '%',
    '--scene-y': Math.floor((light - 1) / 5) * 20 + 10 + '%',
    '--scene-speed': 4 + ((art.motion ?? 1) % 10) + 's',
    '--scene-season': (date?.getUTCMonth() ?? 0) * 30 + 'deg',
  } as CSSProperties;
}

export function themedCategory(t: Record<string, unknown>) {
  const description = [t.name, t.variant, t.type, t.tournament_type, t.game_type, t.gameType]
    .join(' ')
    .toLowerCase();
  if (t.satellite_target_id || description.includes('satellite')) return 'Satellite';
  if (t.is_mystery_bounty || t.isMysteryBounty || description.includes('mystery')) return 'Mystery';
  if (t.isPko || t.isBounty || t.is_pko || t.is_bounty || /knockout|bounty|pko/.test(description))
    return 'Knockout';
  if (t.free_buy || /free[ -]?(roll|buy)/.test(description)) return 'Free Buy';
  if (/hyper/.test(description)) return 'Hyper';
  if (t.isTurbo || t.is_turbo || /turbo|rush/.test(description)) return 'Turbo';
  if (/champion|final|cup/.test(description)) return 'Championship';
  if (/high roller|diamond/.test(description)) return 'High Roller';
  if (/night|moon/.test(description)) return 'Nightly';
  if (/sunday|major/.test(description)) return 'Major';
  if (/deep|stack/.test(description)) return 'Deep Stack';
  if (/omaha|plo/.test(description)) return 'Omaha';
  if (t.isRebuy || t.is_rebuy || description.includes('rebuy')) return 'Rebuy';
  if (Number(t.buyIn ?? Number(t.buy_in_amount ?? t.buy_in) + Number(t.buy_in_fee ?? 0)) >= 500)
    return 'High Roller';
  if (Number(t.guaranteed_prize ?? t.guaranteedPrize) >= 50000) return 'Major';
  const hour = eventClock(t)?.getUTCHours();
  return hour != null && hour < 9 ? 'Nightly' : 'Daily';
}

const overlays = [
  'Sheen',
  'Clouds',
  'Diamond',
  'Halo',
  'Lightning',
  'Stardust',
  'City Lights',
  'Aurora',
  'Snow',
  'Confetti',
] as const;
const highlights = ['Title', 'Rim', 'Guarantee'] as const;
export function motionLayers(n: number) {
  const overlay = overlays[(n - 1) % overlays.length];
  const highlight = highlights[Math.floor((n - 1) / overlays.length)];
  return overlay && highlight
    ? { overlay, highlight, label: overlay + ' · ' + highlight }
    : undefined;
}
export function automaticMotion(status: string, t: Record<string, unknown>) {
  if (status === 'completed' || status === 'final_table') return 20;
  if (!['registering', 'running', 'late_reg'].includes(status)) return 0;
  const family = themedCategory(t);
  switch (family) {
    case 'Nightly':
      return 7;
    case 'Mystery':
      return 14;
    case 'Turbo':
    case 'Hyper':
      return 15;
    case 'High Roller':
      return 3;
    case 'Championship':
      return 26;
    default:
      return 1;
  }
}

// Presets only set display layers. The administrator can change them before saving.
export const seasonalDesigns = [
  ['January Ice', 'freeze', 87, 'ice', 9],
  ['February Hearts', 'happy-hour-bounty', 88, 'ruby', 4],
  ['March Emerald', 'free', 89, 'emerald', 6],
  ['April Shower', 'library-003', 99, 'steel', 15],
  ['May Crown', 'major', 21, 'bronze', 11],
  ['June Sunshine', 'morning-free-buy', 78, 'gold', 21],
  ['July Stars', 'library-018', 90, 'royal', 26],
  ['August Islands', 'afternoon-free-buy', 55, 'ocean', 2],
  ['September Classic', 'deep', 76, 'navy', 14],
  ['October Moon', 'nightly', 77, 'midnight', 7],
  ['November Gold', 'champion', 92, 'pearl', 20],
  ['December Gifts', 'midnight-free-buy', 91, 'ice', 19],
] as const;
export function seasonalDesign(draft: MttArtworkDraft, index: number) {
  const preset = seasonalDesigns[index];
  if (!preset) return draft;
  const [, theme, feature, accent, motion] = preset;
  return {
    ...draft,
    imageUrl: undefined,
    theme,
    feature,
    accent,
    motion,
    rotation: 'fixed' as const,
  };
}
