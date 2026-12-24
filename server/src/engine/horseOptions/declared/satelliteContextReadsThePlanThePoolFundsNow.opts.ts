export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A SATELLITE IS READ BEFORE ENTRY CLOSES (2026-12-22, PLO lead-24 worker satshort24). Until its award plan is written a
     *  satellite's context is incomplete and every tournament reader stands aside. On, it is read on the seats the pool funds
     *  now, with no bubble and no seat lock while entry is open (satelliteContextOnTheCurrentPool). Default OFF: only
     *  explicit true turns it on; unset or false decides exactly as before. */
    satelliteContextReadsThePlanThePoolFundsNow?: boolean;
  }
}
