export type MttArtworkDraft = { theme?: string; imageUrl?: string; includeGuarantee?: boolean };

/** Dates and amounts always come from the event. Never serialize preview text or financial overrides. */
export function artworkDraft(value: unknown): MttArtworkDraft {
  if (!value || typeof value !== 'object') return {};
  const draft = value as MttArtworkDraft;
  const selected: MttArtworkDraft = {};
  if (draft.includeGuarantee === true) selected.includeGuarantee = true;
  if (typeof draft.imageUrl === 'string' && draft.imageUrl) selected.imageUrl = draft.imageUrl;
  else if (typeof draft.theme === 'string' && draft.theme) selected.theme = draft.theme;
  return selected;
}

export function artworkPreview(config: Record<string, unknown>, clubId: string) {
  return {
    club_id: clubId,
    name: String(config.name || 'Tournament'),
    game_type: String(config.gameVariant || 'NLH'),
    tournament_type: String(config.type || 'mtt'),
    buy_in_amount: Math.max(0, Math.round(Number(config.buyIn) || 0)),
    buy_in_fee: 0,
    guaranteed_prize: Math.max(0, Math.round(Number(config.guaranteedPrize) || 0)),
    mtt_artwork: artworkDraft(config.mttArtwork),
  };
}
