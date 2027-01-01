## Batch VIP6: Club Arena reward pages

| Surface                | Source                                                            | Change                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Challenges and Bonuses | MemberRewardCard.tsx, DailyBonusPage.tsx, DailyChallengesPage.tsx | Pictorial daily views and distinct scenes, with shared glass controls through the activity, calendar, receipt and period views |
| Bankroll Challenge     | BankrollChallengePage.tsx                                         | Illustrated section navigation and wallet progress against the current target                                                  |
| Rakeback               | RakebackPage.tsx                                                  | Earnings and history views with an illustrated summary                                                                         |
| Achievements           | AchievementsPage.tsx                                              | Category tiles, rewards and detail dialogs                                                                                     |
| Leaderboard            | LeaderboardPage.tsx                                               | Standings, period controls and prize wizard                                                                                    |

The shared finish lives in src/styles/vipRewards.css. Coverage checks view selection, wallet-only progress, focus on rule headings and route-specific layouts. The app shell and all RPC decisions remain with their existing owners.
