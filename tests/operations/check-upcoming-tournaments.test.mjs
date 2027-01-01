import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateUpcomingTournament,
  evaluateUpcomingTournaments,
} from '../../scripts/ops/check-upcoming-tournaments.mjs';

const NOW_MS = Date.parse('2026-12-27T12:00:00Z');
const IN_3_MIN = '2026-12-27T12:03:00Z';
const IN_30_MIN = '2026-12-27T12:30:00Z';
const PAST_5_MIN = '2026-12-27T11:55:00Z';

const VALID_BLINDS = [
  { level: 1, small_blind: 25, big_blind: 50, duration_minutes: 10 },
  { level: 2, small_blind: 50, big_blind: 100, duration_minutes: 10 },
];

const CLUBS = {
  'club-active': { id: 'club-active', is_active: true, status: 'active' },
  'club-inactive': { id: 'club-inactive', is_active: false, status: 'archived' },
};
const UNIONS = {
  'union-active': { id: 'union-active', is_active: true },
  'union-closed': { id: 'union-closed', is_active: false, status: 'closed' },
};
const TARGETS = {
  'target-open': { id: 'target-open', status: 'REGISTERING' },
  'target-cancelled': { id: 'target-cancelled', status: 'CANCELLED' },
  'target-completed': { id: 'target-completed', status: 'COMPLETED' },
};

test('valid scheduled tournament within T-5m passes with zero blockers', () => {
  const res = validateUpcomingTournament(
    {
      id: 't-1',
      name: 'Nightly 35K',
      status: 'REGISTERING',
      start_time: IN_3_MIN,
      blind_structure: VALID_BLINDS,
      club_id: 'club-active',
      union_id: 'union-active',
      satellite_target_id: 'target-open',
    },
    { nowMs: NOW_MS, clubsById: CLUBS, unionsById: UNIONS, targetsById: TARGETS }
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.blockers, []);
});

test('flags null blind_structure, inactive club/union, and terminal satellite parent', () => {
  const res = validateUpcomingTournament(
    {
      id: 't-bad',
      name: 'Broken Sat',
      status: 'REGISTERING',
      start_time: PAST_5_MIN,
      blind_structure: null,
      club_id: 'club-inactive',
      union_id: 'union-closed',
      satellite_target_id: 'target-cancelled',
    },
    { nowMs: NOW_MS, clubsById: CLUBS, unionsById: UNIONS, targetsById: TARGETS }
  );
  assert.equal(res.ok, false);
  const codes = res.blockers.map((b) => b.code);
  assert.deepEqual(codes, [
    'start_time_already_past',
    'missing_blind_structure',
    'club_inactive',
    'union_inactive',
    'satellite_target_terminal',
  ]);
});

test('flags missing start_time, malformed blinds, and missing club/target pointers', () => {
  const res = validateUpcomingTournament(
    {
      id: 't-malformed',
      name: 'Malformed',
      status: 'SCHEDULED',
      start_time: null,
      blind_structure: [{ small_blind: 0, big_blind: 50, duration_minutes: 10 }],
      club_id: 'club-missing',
      satellite_target_id: 'target-missing',
    },
    { nowMs: NOW_MS, clubsById: CLUBS, unionsById: UNIONS, targetsById: TARGETS }
  );
  assert.equal(res.ok, false);
  const codes = res.blockers.map((b) => b.code);
  assert.deepEqual(codes, [
    'invalid_start_time',
    'invalid_blind_structure',
    'club_not_found',
    'satellite_target_not_found',
  ]);
});

test('evaluateUpcomingTournaments filters to T-5m window and ignores completed/far-future events', () => {
  const report = evaluateUpcomingTournaments(
    [
      {
        id: 't-soon-ok',
        name: 'Soon OK',
        status: 'REGISTERING',
        start_time: IN_3_MIN,
        blind_structure: JSON.stringify(VALID_BLINDS),
        club_id: 'club-active',
      },
      {
        id: 't-far-broken',
        name: 'Far Future',
        status: 'REGISTERING',
        start_time: IN_30_MIN,
        blind_structure: null,
        club_id: 'club-active',
      },
      {
        id: 't-done',
        name: 'Already Completed',
        status: 'COMPLETED',
        start_time: PAST_5_MIN,
        blind_structure: null,
        club_id: 'club-inactive',
      },
    ],
    { nowMs: NOW_MS, windowMinutes: 5, clubsById: CLUBS, unionsById: UNIONS, targetsById: TARGETS }
  );
  assert.equal(report.checkedCount, 1);
  assert.equal(report.blockedCount, 0);
  assert.equal(report.ok, true);
});
