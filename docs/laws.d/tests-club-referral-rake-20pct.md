# tests/club-referral-rake-20pct.law.test.ts

Guards the 20% club referral rake tracking and claiming migration: money-RPC registration before CREATE, live-session check, advisory claim lock, non-agent eligibility, cash + tournament rake calculation, atomic chip_ledger + wallet_transactions accounting, zero hot-table FK locks, and @live-proof checks.
