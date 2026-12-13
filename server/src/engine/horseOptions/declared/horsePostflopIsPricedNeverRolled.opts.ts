export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * horsePostflopIsPricedNeverRolled (lead-19 nocoin19b 2026-12-11, default OFF, read `=== true`): postflop, no draw
     * decides: the rolled bluff sites priced as horseBluffIsPricedNeverRolled prices them, the main equity converged
     * (3x, node-seeded), the V38 tie by converged EV then the lower-variance action, the value sites V1/V2/V4/V7/V8
     * priced on measured continuing ranges (else the recorded (1+eq)/2 fallback); none of the three determinism
     * options is turned on (HorsePostflopIsPricedNeverRolled.ts).
     */
    horsePostflopIsPricedNeverRolled?: boolean;
  }
}
