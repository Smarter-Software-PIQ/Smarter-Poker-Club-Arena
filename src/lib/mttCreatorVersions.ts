import {
  isSupportedMttPayoutDepth,
  MTT_DEFAULT_PAYOUT_DEPTH,
} from '../../server/src/tournament/mttPayoutDepth';
import { validateMttBlindStructure } from '../../server/src/domain/tournamentBlindContract';
import { artworkDraft } from './mttArtworkDraft';
import { isValidTimeZone } from '../utils/multiDaySchedule';

export { localStartProblem } from '../utils/multiDaySchedule';
// Both creator controls allow an explicit zero (close at the start) or
// one of twenty levels. An empty imported value is not an explicit zero.
export function registrationDeadlineProblem(value: unknown) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 20
    ? null
    : 'Choose When Registration Closes. Select No Late Registration Or A Cutoff Level From 1 To 20.';
}

export const VERSION_BYTES = 128 * 1024;
const choices: Record<string, string[]> = {
  gameMode: ['mtt'],
  gameVariant: ['NLH', 'PLO4', 'PLO5', 'PLO6', 'PLO8', 'SHORT_DECK', 'FLH', 'FLO8'],
  entryRules: ['freezeout', 'rebuy', 'reentry'],
  mttEntryRules: ['freezeout', 'rebuy', 'reentry', 'free_buy'],
  prizeStyle: ['regular', 'bounty', 'progressive_bounty', 'mystery_bounty'],
  format: [
    'mtt_freezeout',
    'mtt_free_buy',
    'mtt_rebuy',
    'mtt_reentry',
    'bounty',
    'progressive_bounty',
    'mystery_bounty',
    'xmtt',
  ],
  mysteryProfile: ['classic', 'balanced', 'jackpot'],
  recurrence: ['none', 'weekly', 'monthly', 'daily'],
  scheduleCadence: ['weekly', 'monthly', 'daily'],
  scheduleMode: ['times', 'interval'],
  mode: ['times', 'interval'],
  startTimeMode: ['now', 'scheduled', 'schedule_only'],
  blindStructure: ['slow', 'standard', 'turbo', 'hyper_turbo'],
  payoutStructure: ['payout3'],
};
function invalid(): never {
  throw new Error('Invalid Tournament Version. Check The File, Game And Club.');
}
function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function validateShape(source: unknown, shape: unknown, key = '') {
  if (key === 'mttArtwork') {
    if (!record(source)) invalid();
    const art = artworkDraft(source);
    if (
      Object.keys(source).length !== Object.keys(art).length ||
      Object.entries(art).some(([k, v]) => source[k] !== v)
    )
      invalid();
    return;
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(source) || source.length > 500) invalid();
    if (key === 'levels') {
      for (const row of source) {
        if (
          !record(row) ||
          Object.keys(row).some(
            (k) =>
              !['level', 'smallBlind', 'bigBlind', 'ante', 'durationMinutes', 'isBreak'].includes(k)
          )
        )
          invalid();
        if (
          !['level', 'smallBlind', 'bigBlind', 'ante', 'durationMinutes'].every(
            (k) => typeof row[k] === 'number' && Number.isFinite(row[k])
          ) ||
          ('isBreak' in row && row.isBreak !== false)
        )
          invalid();
      }
    } else if (key === 'days') {
      if (source.length < 2 || source.length > 14) invalid();
      for (const row of source) validateShape(row, { endAfterLevel: 0, startsAtLocal: '' });
    } else if (key === 'scheduleDays' || key === 'daysOfWeek') {
      if (source.some((n) => !Number.isInteger(n) || n < 0 || n > 6)) invalid();
    } else if (key === 'scheduleTimes' || key === 'startTimesUtc') {
      if (source.some((t) => typeof t !== 'string' || !clock.test(t))) invalid();
    } else invalid();
    return;
  }
  if (record(shape)) {
    if (!record(source) || Object.keys(source).length !== Object.keys(shape).length) invalid();
    for (const prop of Object.keys(shape)) {
      if (!Object.prototype.hasOwnProperty.call(source, prop)) invalid();
      validateShape(source[prop], shape[prop], prop);
    }
    return;
  }
  if (typeof source !== typeof shape) invalid();
  if (
    typeof source === 'number' &&
    (!Number.isFinite(source) ||
      source < 0 ||
      source > Number.MAX_SAFE_INTEGER ||
      (key !== 'addOnMultiplier' && !Number.isSafeInteger(source)))
  )
    invalid();
  if (typeof source === 'string') {
    if (source.length > 500 || /\p{Cc}/u.test(source.replace(/[\n\r]/g, ''))) invalid();
    if (choices[key] && !choices[key].includes(source)) invalid();
    if (key === 'timeZone' && !isValidTimeZone(source)) invalid();
    if (key === 'scheduledTime' && source && !clock.test(source)) invalid();
    if (key === 'scheduledDate' && source && !/^\d{4}-\d\d-\d\d$/.test(source)) invalid();
    if (
      (key === 'startTime' || key === 'startsAtLocal') &&
      source &&
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(source)
    )
      invalid();
    if (key === 'satelliteTargetId' && source && !/^[a-f0-9-]{36}$/i.test(source)) invalid();
    if (
      !choices[key] &&
      ![
        'name',
        'shortDescription',
        'scheduledTime',
        'scheduledDate',
        'startTime',
        'startsAtLocal',
        'timeZone',
        'satelliteTargetId',
      ].includes(key) &&
      !/^\d{0,15}$/.test(source)
    )
      invalid();
  }
}

export function readCreatorVersion<T extends { name: string }>(
  text: string,
  scope: string,
  shape: T
): T {
  if (new TextEncoder().encode(text).length > VERSION_BYTES) invalid();
  const parsed: unknown = JSON.parse(text);
  if (!record(parsed) || parsed.version !== 1 || parsed.scope !== scope || !record(parsed.draft))
    invalid();
  const d = parsed.draft;
  validateShape(d, shape);
  if (
    ('lateRegLevels' in d && registrationDeadlineProblem(d.lateRegLevels)) ||
    ('lateRegistrationLevel' in d && registrationDeadlineProblem(d.lateRegistrationLevel))
  )
    invalid();
  if (
    typeof d.name !== 'string' ||
    !d.name.trim() ||
    d.name.length > 100 ||
    !Number.isSafeInteger(Number(d.startingChips)) ||
    Number(d.startingChips) <= 0 ||
    d.buyIn === '' ||
    !Number.isSafeInteger(Number(d.buyIn))
  )
    invalid();
  if ('levels' in d) {
    // A copy saved while MTTs paid 15% restores at today's depth.
    if (d.payoutPercent === 15) d.payoutPercent = MTT_DEFAULT_PAYOUT_DEPTH;
    if (d.name.length > 44 || !isSupportedMttPayoutDepth(d.payoutPercent)) invalid();
    validateMttBlindStructure(d.levels, d.startingChips);
    if (d.generateSatellites && !(Number(d.genSatCount) >= 1 && Number(d.genSatCount) <= 10))
      invalid();
  }
  if (
    'scheduleDayOfMonth' in d &&
    (Number(d.scheduleDayOfMonth) < 1 || Number(d.scheduleDayOfMonth) > 31)
  )
    invalid();
  return d as T;
}
