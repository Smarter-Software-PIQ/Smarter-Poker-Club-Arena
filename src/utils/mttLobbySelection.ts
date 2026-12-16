// A schema cache refresh can lag behind the deploy. Only a missing artwork
// column warrants a retry without that column. Never retry auth/scope failures.
export function missingMttArtworkColumn(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: string; message?: string };
  return (code === '42703' || code === 'PGRST204') && /\bmtt_artwork\b/i.test(message ?? '');
}

export type LobbyLimits = {
  mine: boolean;
  maxBuyIn: string;
  minGuarantee: string;
  minStack: string;
};
export const defaultLobbyLimits: LobbyLimits = {
  mine: false,
  maxBuyIn: '',
  minGuarantee: '',
  minStack: '',
};

export function withinLobbyLimits(
  event: {
    isRegistered: boolean | null;
    buyIn: number;
    guaranteedPrize: number;
    startingChips: number;
  },
  limits: LobbyLimits
): boolean {
  return (
    (!limits.mine || event.isRegistered === true) &&
    (!limits.maxBuyIn || event.buyIn <= Number(limits.maxBuyIn)) &&
    (!limits.minGuarantee || event.guaranteedPrize >= Number(limits.minGuarantee)) &&
    (!limits.minStack || event.startingChips >= Number(limits.minStack))
  );
}
