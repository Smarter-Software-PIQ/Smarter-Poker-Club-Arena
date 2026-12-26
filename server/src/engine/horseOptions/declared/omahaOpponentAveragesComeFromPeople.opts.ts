export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A STRANGER IS GUESSED TO PLAY LIKE PEOPLE (2026-12-25, PLO lead-26 worker pooled42; HorseOpponentPeopleAverages).
     *  PLO4 and PLO5: the averages behind every read of
     *  an opponent are people's instead of the Horses'. The envelope's edges and the presumed-aggressor line do not move.
     *  Every opponent alike. Default OFF: only explicit true turns it on; unset or false decides as before. */
    omahaOpponentAveragesComeFromPeople?: boolean;
  }
}
