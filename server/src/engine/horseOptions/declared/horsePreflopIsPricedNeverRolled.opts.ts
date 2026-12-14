export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * horsePreflopIsPricedNeverRolled (lead-20 nocoin3 2026-12-13, default OFF, read `=== true`): every preflop draw
     * (open / 3-bet / 4-bet sizes, the PLO pot shade, the bluff / squeeze / trap / limp mixes, the PLO elite 3-bet mix,
     * the Nash chart's mixed cells, the V38 call band, the strength jitter) takes a priced replacement: sizes by range
     * EV over the size function's own band (ties: the smallest tied size, never by the cards), mixes by the EV of each
     * branch on the Horse's cards against the opponent's measured range. Implies no other determinism option
     * (HorsePreflopPricedNeverRolled.ts).
     */
    horsePreflopIsPricedNeverRolled?: boolean;
  }
}
