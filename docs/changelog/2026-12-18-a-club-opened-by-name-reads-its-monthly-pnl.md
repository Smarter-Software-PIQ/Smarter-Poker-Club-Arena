# 2026-12-18: a club opened by name reads its Monthly P&L

`/clubs/<name>/financials` showed "Monthly P&L Unavailable". `ClubFinancialsPage`
handed the route parameter to `MonthlyClubPnl`, which sends it to
`fn_club_monthly_pnl(p_club_id uuid)`; a club name there is Postgres 22P02.
Measured in the 24 hours to 2026-12-18 6:30 PM CST: 49 such refusals, all of
them this one call.

## Shipped

- `MonthlyClubPnl` waits for the page's `resolvedClubId` and is given that.
- `AgentManagementPage` had the same defect in two panels: Hierarchy
  (`AgentAssignmentPanel`, `fn_can_manage_club_assignments(uuid)`) and Players
  (`PlayerSearch`, `club_members.club_id`). Both now receive the resolved id.
- `tests/components/club-financials-by-club-name.test.tsx` and
  `tests/components/agent-management-by-club-name.test.tsx` open the pages by
  name; both fail on the old pages.

## Deliberately not changed

- `ClubFinancialDashboard`, `RakeReports`, `DynamicWallet`,
  `WalletCashierModal` and `PlayerWalletModal` on the same page resolve the
  parameter themselves.
- `AgentPromoPanel` would send a club name as it stands, but `CashierPage`
  mounts only with no club in the address (`CashierEntrance` redirects every
  named club to the trade cashier), so no route reaches it with one.
