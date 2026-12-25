export const artworkAccents = {
  ice: '#9feaff',
  royal: '#4979ff',
  steel: '#aec3dd',
  emerald: '#43cfad',
  bronze: '#e89963',
  violet: '#ac96ff',
  navy: '#255697',
  ruby: '#ef5965',
  ocean: '#0fb7eb',
  pearl: '#fff3e7',
  gold: '#ffcd68',
  midnight: '#5362a4',
};
export const controls = {
  frame: [1, 20],
  light: [1, 25],
  motion: [0, 30],
  typeface: [1, 15],
  focal: [0, 100],
  scale: [80, 110],
  feature: [1, 100],
} as const;
export type MttArtworkDraft = Partial<Record<keyof typeof controls, number>> & {
  theme?: string;
  imageUrl?: string;
  includeGuarantee?: boolean;
  logoUrl?: string;
  sponsorUrl?: string;
  rotation?: 'fixed' | 'day' | 'season' | 'rotate';
  accent?: keyof typeof artworkAccents;
};
/** Dates and amounts always come from the event. Never serialize preview text or financial overrides. */
export function artworkDraft(value: unknown): MttArtworkDraft {
  if (!value || typeof value !== 'object') return {};
  const draft = value as MttArtworkDraft;
  const selected: MttArtworkDraft = {};
  if (draft.includeGuarantee === true) selected.includeGuarantee = true;
  if (typeof draft.imageUrl === 'string' && draft.imageUrl) selected.imageUrl = draft.imageUrl;
  else if (typeof draft.theme === 'string' && draft.theme) selected.theme = draft.theme;
  for (const field of Object.keys(controls) as (keyof typeof controls)[]) {
    const n = draft[field],
      [min, max] = controls[field];
    if (typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max) selected[field] = n;
  }
  for (const field of ['logoUrl', 'sponsorUrl'] as const) {
    if (typeof draft[field] === 'string' && draft[field]) selected[field] = draft[field];
  }
  if (draft.accent && Object.prototype.hasOwnProperty.call(artworkAccents, draft.accent))
    selected.accent = draft.accent;
  if (draft.rotation && ['fixed', 'day', 'season', 'rotate'].includes(draft.rotation))
    selected.rotation = draft.rotation;
  return selected;
}

export function artworkPreview(config: Record<string, unknown>, clubId: string) {
  return {
    club_id: clubId,
    start_time: config.startTime,
    name: String(config.name || 'Tournament'),
    game_type: String(config.gameVariant || 'NLH'),
    tournament_type: String(config.type || 'mtt'),
    buy_in_amount: Math.max(0, Math.round(Number(config.buyIn) || 0)),
    buy_in_fee: 0,
    guaranteed_prize: Math.max(0, Math.round(Number(config.guaranteedPrize) || 0)),
    mtt_artwork: artworkDraft(config.mttArtwork),
  };
}
