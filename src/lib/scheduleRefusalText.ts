/**
 * One plain sentence for each reason the engine records when a recurring
 * schedule cannot put its event on the board. The codes are written by
 * server/src/services/scheduleRefusals.ts and ScheduledTournamentService.ts;
 * tests/components/scheduleRefusalNotice.test.tsx fails when one has no words.
 */
export const SCHEDULE_REFUSAL_TEXT: Readonly<Record<string, string>> = {
  guarantee_not_covered:
    'The Bank Does Not Hold Enough To Cover This Guarantee. Add To The Bank Or Lower The Guarantee.',
  name_and_time_already_used:
    'Another Event With The Same Name Already Starts At This Time. Change The Name Or The Start Time.',
  outside_daily_hours:
    'Tournaments Can Start From 6:00 AM To 11:00 PM Chicago Time. Pick A Start Time In Those Hours.',
  time_zone_unknown: 'The Time Zone Of This Schedule Is Not Recognized. Save It Again.',
  settings_unreadable: 'The Settings Of This Schedule Could Not Be Read. Create It Again.',
  settings_refused:
    'The Settings Of This Schedule Cannot Make A Tournament. Check Them Or Create It Again.',
  structure_missing: 'This Schedule Has No Blind Or Payout Structure. Choose Both.',
  game_not_supported: 'This Game Cannot Run As A Tournament. Pick Another Game.',
  seat_first_format:
    'Spins And Heads-Up Games Start When Their Seats Fill, So They Cannot Be Scheduled. Switch This Schedule Off.',
  more_paid_places_than_players:
    'This Tournament Pays More Places Than It Has Seats. Reduce The Paid Places Or Add Seats.',
  bounty_satellite: 'A Satellite Cannot Also Be A Bounty Tournament. Choose One Of Them.',
  bounty_settings_refused:
    'The Bounty Does Not Fit This Buy-In. Lower The Bounty Or Raise The Buy-In.',
  buy_in_not_allowed: 'This Buy-In Is Not Allowed. Choose A Whole Number Of Chips.',
  rebuy_settings_refused: 'The Rebuy Or Add-On Settings Do Not Fit This Tournament. Check Them.',
  satellite_target_cancelled:
    'The Event This Satellite Awards Seats Into Was Cancelled. Pick Another Target.',
  satellite_target_not_usable:
    'This Satellite Cannot Award Seats Into Its Target Event. Pick Another Target.',
  club_is_in_a_union:
    'A Club In A Union Does Not Run Its Own Schedule, The Union Does. Switch This Schedule Off.',
  club_closed: 'This Club Is Closed, So It Cannot Run Tournaments.',
};

const UNKNOWN_REASON =
  'This Event Could Not Be Created. Check Its Settings, Or Contact Support If They Look Right.';

export function scheduleRefusalText(reason: string): string {
  return Object.prototype.hasOwnProperty.call(SCHEDULE_REFUSAL_TEXT, reason)
    ? SCHEDULE_REFUSAL_TEXT[reason]
    : UNKNOWN_REASON;
}
