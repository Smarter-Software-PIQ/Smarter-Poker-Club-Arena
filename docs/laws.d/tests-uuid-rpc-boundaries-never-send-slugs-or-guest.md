# tests/uuid-rpc-boundaries-never-send-slugs-or-guest.law.test.ts

UUID-typed Supabase RPCs and queries (`fn_lightning_prime_time_lobby` and `fetchTournamentResult`) must never receive route slugs like `"kings-club"` or guest sentinels like `"guest"`; `ClubHomePage` passes resolved `club.id` (UUID) to `LightningPrimeTimeBanner`.
