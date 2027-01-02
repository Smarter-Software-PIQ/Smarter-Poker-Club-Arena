# tests/kings-club-auto-payout-sync-and-freeze-hold.law.test.ts

Signup-bonus awards (`sp_signup_welcome_back_awards`) and denials (`ca_signup_bonus_reviews`) must atomically mirror into `club_invite_promo_offers` and `club_invite_ticket_queue` in the same transaction; freeze-window `fn_claim_kings_club_ad_offer` claims (including `ticket35`) must be held in `signup_chips_held_by_break` and thawed automatically on break release; `fn_player_signup_offer_state` must classify chip-dumping-disqualified players as `denied`; and the migration must remain strictly non-engine.
