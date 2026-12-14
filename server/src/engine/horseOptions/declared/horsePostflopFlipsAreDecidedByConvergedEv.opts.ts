export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * horsePostflopFlipsAreDecidedByConvergedEv (lead-20 nocoin2b 2026-12-13, default OFF, read `=== true`): postflop,
     * the rolled bluff sites are priced as horseBluffIsPricedNeverRolled prices them (the size inside the engine's own
     * band by that price), the main equity is converged (3x, node-seeded), and the V38 indifference draw is replaced by
     * the highest converged EV (no tie rule, no passive default). The value sites keep today's behaviour (stage 2c);
     * it implies no other option (HorsePostflopFlipsAreDecidedByConvergedEv.ts).
     */
    horsePostflopFlipsAreDecidedByConvergedEv?: boolean;
  }
}
