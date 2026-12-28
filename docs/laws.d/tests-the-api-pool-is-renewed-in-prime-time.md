# tests/the-api-pool-is-renewed-in-prime-time.law.test.ts

The API's connections are renewed every ten minutes at every hour. Skipping it from 19:45 to 22:30 ran the database out of memory on December 26, 2026.
