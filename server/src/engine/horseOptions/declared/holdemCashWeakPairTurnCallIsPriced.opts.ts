export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NLH CASH (TABLE AND LIGHTNING), A WEAK PAIR'S CALL OF A TURN WAGER IS PRICED (2026-12-22, cashtwo25;
     *  HorseHoldemCashWeakPairTurnCall.ts, HorseHoldemCashTurnWagerRanges.json). The turn, two players live, the Horse
     *  holds one pair below the top board card and faces the street's first bet or a raise of its own bet: a call the
     *  decision would make is kept only when realization x equity against the measured range of that wager (size, flop
     *  line, pot type; the river dealt out) x the pot after the call beats the call. Otherwise it folds. Never turns a
     *  fold into a call, never touches a raise; no random draw, no identity. Default OFF: only explicit true turns it
     *  on; unset or false decides exactly as before. */
    holdemCashWeakPairTurnCallIsPriced?: boolean;
  }
}
