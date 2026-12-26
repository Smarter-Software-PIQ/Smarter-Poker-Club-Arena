# tests/one-law-does-not-spend-the-hours-requests.law.test.ts

A law landing on main reads every pull request's checks in one query, so its runs cannot use up the hourly GitHub requests all jobs share and strand every merge (2026-12-26).
