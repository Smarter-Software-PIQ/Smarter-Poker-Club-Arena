/** VIP is bought with money only (owner, 2026-12-17), so no Diamond list ever offers it. */
export const isNeverSoldForDiamonds = (kind: string, title: string): boolean =>
  kind.toLowerCase().includes('vip') || /\bvip\b/i.test(title);
