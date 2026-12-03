# server/src/engine/anonymousTableEventsNameTheSeat.law.test.ts

At an anonymous table (`tables.is_anonymous`) every engine event that names a seated player to the table's viewers (seat_taken, insurance_offers and its opponents, the insurance decision events, all_in_equity) carries the seat name through `eventDisplayName` (`Player <seat>`, from `anonymousSeatName`) with no avatar and the user id kept; at an ordinary table each payload is unchanged.
