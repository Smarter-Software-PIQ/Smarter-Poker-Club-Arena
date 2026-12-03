# Signup Bonus And 25 To 1K Bankroll Challenge Rules

Owner orders: Dan, 2026-12-02. Posted for players at
`https://smarter.poker/hub/club-arena/bankroll-challenge`. Enforced by
migrations `20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql`
and `20261203054231_signup_bonus_asks_the_door_on_a_union_club_join.sql`. The
page prints the same lists from `src/config/bankrollChallengeRules.ts`.

## Hard Law: Signup Bonus

Through January 1, 2027, everyone who signs up for Club Arena and verifies their phone number gets 25 free chips automatically, paid from the Midway Union promo wallet, under any agent. After that, players who sign up under KingFish and verify their phone and email get 25 free chips.

Dan, 2026-12-02 23:30 America/Chicago: "for the next 30 days, EVERY SINGLE
PERSON who signs up for the club arena, gets the 25 promo chip bonus, no mater
what agent the sign up under, make sure its funded from the union promo wallet
and given to all players who verify there phone number." The KingFish law (Dan,
18:55 and 18:56) stands outside that window.

1. **Everyone, Through January 1, 2027.** Accounts created from 23:30 Chicago on
   December 2, 2026 until 23:30 Chicago on January 1, 2027 qualify under any
   agent, or none, once the phone number is verified.
2. **After That, KingFish Signups.** Accounts created under KingFish since 18:55
   Chicago on December 2, 2026 qualify once both the phone number and the email
   are verified.
3. **Paid From The Union.** Exactly 25 chips from the Midway Union promo wallet,
   into the Midway Union club the player belongs to (the club of the invite they
   joined, else their latest active union club). A player with an invite still
   pending is paid when the invited club's join completes. A player with no club
   and no invite is joined to KINGS CLUB and paid there. A club outside the
   Midway Union is never paid.
4. **Once Per Person.** One award per player for life, one per verified phone
   number and device, and one payment id per player for both laws, so nobody is
   paid by both.

The door is `public.fn_ca_signup_bonus` (`fn_ca_kingfish_signup_bonus` is a
wrapper of it). It is asked when a phone is verified, when an invite join
completes, and when a membership in a Midway Union club is created or activated
for a player in the window. Nothing scheduled pays it.

## Hard Law: 25 To 1K Bankroll Challenge

1. **Sign Up And Verify.** Sign up for Club Arena and verify your phone number to get your 25 free signup chips.
2. **25 Free Chips, Added Automatically.** Your 25 free chips are added to your club wallet the moment you qualify, and your challenge starts there.
3. **Turn 25 Into 1,000.** Reach 1,000 chips in that club wallet to receive a 2,500 chip bonus, paid once.
4. **Only Earned Chips Count.** Chips you win at the tables, tournament prizes, Diamond game prizes and chips from diamonds you earned count.
5. **No Transfers Or Deposits.** Any chip transfer from an agent, club, union or player, any deposit, any rakeback payment and any promo chips end your challenge.
6. **No Diamond Purchases.** Buying diamonds or receiving diamonds as a gift ends your challenge.
7. **When They Are Gone, They Are Gone.** If your chips run out, with nothing in your wallet, on a table or in a tournament, your challenge is over.
8. **Table Chips Count When Cashed Out.** Chips on a table count toward 1,000 when you leave the table and they return to your wallet.
9. **One Entry Per Person.** One challenge per person, phone number and device.

## How It Is Tracked

One row per player in `public.ca_bankroll_challenge_entries`, judged only at
wallet and diamond events, never hand by hand. The entry records the club the
25 chips landed in, and that club's wallet is the one that counts.

| Event                                                                                                                                                                                                                                                    | Result                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| The signup door pays the 25 chips                                                                                                                                                                                                                        | Entry starts (`active`) in the paid club                                                                          |
| Wallet inflow from `table_stack` (table_cashout, player_funding, bbj_payout), `prize_liability` (tournament_prize, bounty, refund), `union_wallet` Diamond game prizes (wheel, plinko, crossing, mines, crash), `leaderboard_round` (leaderboard_payout) | Counts; the club wallet at 1,000 or more completes it                                                             |
| Any other wallet inflow (agent_send, club_bank_send, club_bank_claim, promo_send, promo, rakeback, settlement, transfer, escrow_release, ticket_redeem, any new category)                                                                                | Ends: `transfer`                                                                                                  |
| A counted inflow that arrives with the wallet already empty and no chips on a table or in a tournament                                                                                                                                                   | Ends: `busted`                                                                                                    |
| A positive `purchase` or `diamond_gift_received` diamond row                                                                                                                                                                                             | Ends: `diamond_purchase` or `diamond_transfer`                                                                    |
| Completion                                                                                                                                                                                                                                               | Exactly 2,500 chips from the Midway Union promo wallet into the club wallet, once, with one payment id per player |

A completion whose payment is refused stays active and is paid on the
player's next counted inflow. Nothing scheduled pays, ends or repairs an entry.

## Monitoring

The page shows owners and admins a Monitoring section read from
`public.fn_bankroll_challenge_board()`: every signup in the 30-day window
(any agent) and every KingFish signup since his law, with the agent and club
each signed up under, which law applies, phone and email verification, union
club membership, and the bonus paid with amount and time or the exact reason it
is not paid; every challenge entry (club, wallet, table stack, progress toward
1,000, status, ended reason and time, completed time and bonus); and totals
(signups, verified, paid, active, completed, ended by reason, chips paid by each
program, union promo wallet now). Only the KINGS CLUB owner, its co-owners and
admins, and the Midway Union owner may read it. It is read only: it pays
nothing, ends nothing and runs on no schedule.
