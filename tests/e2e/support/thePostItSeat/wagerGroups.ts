// Each chair needs two cold mounts, a live note change and a resize.
// Keep each full-ring side independent, including one mid-side collision.
export const wagerGroups = [
  { seats: 6, chairs: [2, 3, 4, 5, 6] },
  { seats: 9, chairs: [2, 3, 4, 5] },
  { seats: 9, chairs: [6, 7, 8, 9] },
] as const;
