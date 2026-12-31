/**
 * One original set a month: a card back, a portrait frame, a badge and a pin, chosen
 * from that month's check-in chests. The database decides which set a date offers
 * (smarter_private.reward_month_sets); this file only says how each piece is drawn.
 */
export const monthlySets = [
  { key: 'm2701', theme: 'North Star' },
  { key: 'm2702', theme: 'Open Heart' },
  { key: 'm2703', theme: 'Lucky Club' },
  { key: 'm2704', theme: 'Spring Rain' },
  { key: 'm2705', theme: 'First Bloom' },
  { key: 'm2706', theme: 'High Sun' },
  { key: 'm2707', theme: 'Summer Storm' },
  { key: 'm2708', theme: 'Deep Wave' },
  { key: 'm2709', theme: 'Summit' },
  { key: 'm2710', theme: 'Blue Flame' },
  { key: 'm2711', theme: 'Falling Leaf' },
  { key: 'm2712', theme: 'Evergreen' },
] as const;
const pieces = { deck: 'Card Back', frame: 'Frame', badge: 'Badge', pin: 'Pin' } as const;
export type MonthlySlot = keyof typeof pieces;
export const monthlyItems = monthlySets.flatMap(({ key, theme }) =>
  (Object.keys(pieces) as MonthlySlot[]).map((slot) => ({
    id: `cosmetic-${key}-${slot}`,
    slot,
    art: key + slot,
    label: `${theme} ${pieces[slot]}`,
  }))
);
/** The theme of the set a list of items belongs to, or nothing for the original eight. */
export function monthlyTheme(items: readonly string[]) {
  return monthlySets.find(({ key }) => items.some((id) => id.startsWith(`cosmetic-${key}-`)))
    ?.theme;
}
