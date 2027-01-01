// Each chair needs two cold mounts, a live note change and a resize.
// Keep each full-ring side independent; chairs 3 and 8
// are where the wager must slide. At most three chairs share one
// 180 s case: four ran out of it on a slow runner's WebKit with every scene
// correct, and turned main red (2026-12-26, run 51955496799).
export const wagerGroups = [
  { seats: 6, chairs: [2, 3, 4] },
  { seats: 6, chairs: [5, 6] },
  { seats: 9, chairs: [2, 3] },
  { seats: 9, chairs: [4, 5] },
  { seats: 9, chairs: [6, 7] },
  { seats: 9, chairs: [8, 9] },
] as const;
