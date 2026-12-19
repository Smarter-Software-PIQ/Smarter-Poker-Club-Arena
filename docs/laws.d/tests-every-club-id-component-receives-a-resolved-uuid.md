# tests/every-club-id-component-receives-a-resolved-uuid.law.test.ts

Every component that queries a UUID `club_id` column or RPC parameter without resolving route slugs internally must receive a resolved club UUID at every page mount site, never a raw `useParams` route slug.
