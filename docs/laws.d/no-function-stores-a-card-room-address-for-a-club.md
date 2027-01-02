# tests/no-function-stores-a-card-room-address-for-a-club.law.test.ts

A database function that stores the address of a club writes `/hub/club-arena/clubs/<id>`. `/club/<id>` is World Hub's page of a card room and answers a club's id with "Venue Not Found". The law reads the newest body of every function in `supabase/migrations`. Two uses are named in it: a notice about a World Hub page (`page_id`), and `weekly_payout_finalize`, whose address `fn_notification_fill_action_url` corrects before it is stored.
