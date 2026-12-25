export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * horsePostflopValueIsPricedPerCaller (lead-20 nocoin2c 2026-12-13, default OFF, read `=== true`): postflop, stage
     * 2b's parts (the bluff price, the converged estimate, the highest converged EV at V38, the bluff size by EV inside
     * the engine's band) plus the value sites priced instead of rolled: one range model per live opponent gives his
     * fold share and the equity when he calls, the payoff counts every set of callers, and each size of the site's own
     * band is priced (HorsePostflopValueIsPricedPerCaller.ts). It implies no other option.
     */
    horsePostflopValueIsPricedPerCaller?: boolean;
  }
}
