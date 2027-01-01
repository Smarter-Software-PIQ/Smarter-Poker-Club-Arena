# 2026-12-27: the migration rehearsal seeds the promo settings without an expiry

At 1:22 AM Central production's promo settings gained `CHECK (expiry_days IS NULL)`: promo chips never expire. The
rehearsal that tries every migration on a copy of production still seeded that row with a 30 day expiry, so the copy
refused the seed and every migration pull request after it read UNKNOWN and could not merge.

The seed names only the columns a probe reads (`multiplier`, `enforced_from`, `updated_at`). The PostgreSQL test's
settings table now carries production's constraint, so a seed that sets an expiry fails there first.
