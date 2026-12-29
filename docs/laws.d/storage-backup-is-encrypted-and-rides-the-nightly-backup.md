# tests/storage-backup-is-encrypted-and-rides-the-nightly-backup.law.test.ts

Supabase Storage is copied nightly to the Backup host encrypted to a committed public key (no plaintext, no names on the host), incrementally, without a new schedule (it rides the nightly Backup Engine run), reading production read-only, writing only under /var/lib/club-arena-storage-backup and deleting nothing; the fixture restore proof runs on every change; every run reads the room left on the host, even after a failed copy, and one `backup-space` issue is open while that room is less than recent growth.
