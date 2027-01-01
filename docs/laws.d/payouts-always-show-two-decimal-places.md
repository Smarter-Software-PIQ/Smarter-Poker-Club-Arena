# tests/payouts-always-show-two-decimal-places.law.test.ts

Chip payouts always display two decimal places (`830.30`, `111.90`, `94.00`, `0.00`) through `formatPrizeAtUnit` and `formatPrizeCentsAtUnit` across every payout display surface (`RewardsTab`, `DetailOverviewTab`, `TournamentResultsPage`, `TournamentInfoPanel`, `TournamentPage`, `GameLobbyPanel`, `TournamentRankingCard`, `TournamentWinnerOverlay`, `RankingTab`, `FinalTableResults`, `MysteryBountyPanel`), while Diamond payouts remain whole indivisible integers without decimal places.
