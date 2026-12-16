// Shared with registration, which must not load the illustration catalogue on startup.
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function mttTitle(tournament: unknown, fallback?: string): string {
  const t = (tournament ?? {}) as Record<string, unknown>;
  const artwork = (t.mtt_artwork ?? t.mttArtwork) as { includeGuarantee?: boolean } | undefined;
  const dynamic = artwork?.includeGuarantee === true;
  if (!dynamic && fallback !== undefined) return fallback;
  const title =
    String(t.name ?? fallback ?? '')
      .trim()
      .replace(/\s+\((NLH|PLO[4568]?)\)$/i, '') || 'Tournament';
  if (!dynamic) return title;
  // Only strip marked amounts. Flight numbers are part of the event name.
  const base = title.replace(
    /(?:\s+-)?\s+[\d,.]+(?:[km](?:\s*(?:gtd|guaranteed?))?|\s*(?:gtd|guaranteed?))$/i,
    ''
  );
  const amount = Number(t.guaranteed_prize ?? t.guaranteedPrize);
  if (!Number.isFinite(amount) || amount <= 0) return base;
  return base + ' ' + (amount % 1000 === 0 ? fmt.format(amount / 1000) + 'K' : fmt.format(amount));
}
