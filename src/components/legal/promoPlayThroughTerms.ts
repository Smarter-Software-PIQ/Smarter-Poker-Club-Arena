/**
 * A free player's cashouts can total this many times the promo chips he was given, plus his
 * deposits, until he has deposited 100 (Dan, 2026-12-26: "increase the cap to 100x not 10x").
 * The database holds the limit in ca_promo_only_policy; every page that names it reads this.
 * tests/the-promo-limit-is-one-number.law.test.ts keeps the two the same.
 */
export const PROMO_CASHOUT_LIMIT_TIMES = 100;

/** Shared by the actual pre-play agreement, published terms and senders. */
export const PROMO_PLAY_THROUGH_SENDER_TERMS =
  'All Promo Chips Received Can Be Played Right Away. A Promo Can Be Cashed Out Once Four Times The Promo Chips Received Is Paid In Qualifying Fees, Oldest Promo First. Winnings From Promo Chips Can Be Cashed Out Once Four Times All Open Promo Chips Plus Twice Those Winnings Is Paid In Qualifying Fees. Your Own Chips, Deposits And Rakeback Need No Fees To Cash Out.';

export const PROMO_PLAY_THROUGH_TERMS =
  PROMO_PLAY_THROUGH_SENDER_TERMS +
  ` A Tournament Fee Counts Once The Event Starts. Any Player Who Has Received Promo Chips Can Request A Cashout From 14 Days After Signup. Cashable Chips Are Used First. Losing All Remaining Promo Principal And Restricted Promo Profits Ends That Grant Permanently, And One Chip Or Less Left Of A Mostly Lost Promo Returns To Its Fund. Game Prizes Under One Chip Received On The Same Day Are Held As One Promo. A Player May Give Up His Promo Chips: The Chips And Winnings He Cannot Cash Out Yet Return To Their Fund And Cannot Be Restored, And Everything He Can Already Cash Out Stays His. Promo Chips Sent By A Club, Union Or Agent From December 26, 2026 Return To Their Fund If The Player Plays No Hand Or Event Within 7 Days. Promo Chips Do Not Expire, And Winnings From Promo Chips That Cannot Be Cashed Out Yet Expire After 30 Days Without A Hand Or Event Played. A Deposit Does Not End The Rules On Promo Chips Or On Winnings From Them. From December 26, 2026: Promo Chips Can Play Cash Stakes Up To 0.25/0.50 And Enter Events Up To 50 Chips Until Their Fees Are Paid, While A Player With 25 Chips Or More In Net Deposits Can Play His Own Chips At Any Stakes. Total Cashouts Are Limited To ${PROMO_CASHOUT_LIMIT_TIMES} Times The Promo Chips Received Plus Net Deposits Until Net Deposits Reach 100 Chips, When That Limit Ends. A Cashout That Includes Promo Chips Or Winnings From Them, And Any Cashout From An Account With Less Than 25 Chips In Net Deposits, Requires Club Owner Approval And Is Collected On The 15th Of Every Month. Deposits A Player Made Can Be Cashed Out Without Waiting For The 15th. Chips Moved From Your Own Agent Wallet Count As A Deposit Only Up To The Chips That Wallet Was Sold, And Chips Bought And Cashed Out Without Being Played Do Not Count. Purchased Or Sent Tickets Must Use Cashable Chips. Direct Promo-Funded Tournament Entries Keep These Same Fee Requirements. Suspected Chip Dumping Or Shared-Device/IP Clusters Place Cashouts Under Owner Review.`;
