import { describe, expect, it } from 'vitest';
import {
  SPIN_BOARD_RETIRED_SETTING_PREFIX,
  SPIN_BOARD_RETIREMENT_SLUGS,
  retiredOpenBoardAction,
  retiredSpinBoardNames,
  retiredSpinBoardSlugs,
  spinBoardRetirementSlug,
  spinConfigsStillOffered,
  type RetiredOpenBoard,
} from './spinBoardRetirement.js';

const key = (slug: string) => SPIN_BOARD_RETIRED_SETTING_PREFIX + slug;
const CONFIGS = [
  { name: '50 Chip Spin NLH', retirementSlug: 'turbo.nlh.50' },
  { name: '50 Chip Deep Stack Spin NLH', retirementSlug: 'deep.nlh.50' },
  { name: 'Owner Made', retirementSlug: undefined },
];
const open: RetiredOpenBoard = {
  status: 'REGISTERING',
  started_at: null,
  tournament_type: 'SPIN',
  satellite_target_id: null,
  satellite_target: null,
  current_players: 0,
  isPrivateHold: false,
  liveSeats: 0,
};

describe('which boards a settings snapshot retires', () => {
  it('names one slug per board: two speeds, four games, eight buy-ins', () => {
    expect(SPIN_BOARD_RETIREMENT_SLUGS).toHaveLength(64);
    expect(new Set(SPIN_BOARD_RETIREMENT_SLUGS).size).toBe(64);
    expect(spinBoardRetirementSlug('deep', 'PLO6', 100)).toBe('deep.plo6.100');
    expect(SPIN_BOARD_RETIREMENT_SLUGS).toContain('deep.plo6.100');
  });

  it('retires exactly the boards published as 1, and nothing when it cannot tell', () => {
    expect(retiredSpinBoardSlugs(null).size).toBe(0);
    expect(retiredSpinBoardSlugs({}).size).toBe(0);
    expect(retiredSpinBoardSlugs({ values: {} }).size).toBe(0);
    expect([
      ...retiredSpinBoardSlugs({
        values: {
          [key('deep.nlh.50')]: 1,
          [key('turbo.nlh.50')]: 0,
          [key('turbo.plo4.100')]: 2,
          [key('not.a.board')]: 1,
        },
      }),
    ]).toEqual(['deep.nlh.50']);
  });
});

describe('what is still posted', () => {
  it('returns the same array when nothing is retired', () => {
    expect(spinConfigsStillOffered(CONFIGS, new Set())).toBe(CONFIGS);
    expect(retiredSpinBoardNames(CONFIGS, new Set()).size).toBe(0);
  });

  it('drops only the retired boards and names them', () => {
    const retired = new Set(['deep.nlh.50']);
    expect(spinConfigsStillOffered(CONFIGS, retired).map((c) => c.name)).toEqual([
      '50 Chip Spin NLH',
      'Owner Made',
    ]);
    expect([...retiredSpinBoardNames(CONFIGS, retired)]).toEqual(['50 Chip Deep Stack Spin NLH']);
  });
});

describe('an open board whose config is retired', () => {
  it('is closed only when a complete read finds nobody on it', () => {
    expect(retiredOpenBoardAction(open)).toBe('close_empty');
  });

  it('is left to finish when anybody sits at it', () => {
    expect(retiredOpenBoardAction({ ...open, liveSeats: 1 })).toBe('leave_to_finish');
    expect(retiredOpenBoardAction({ ...open, liveSeats: 2, current_players: 2 })).toBe(
      'leave_to_finish'
    );
    // the row counts a player the seat read missed: somebody is entered
    expect(retiredOpenBoardAction({ ...open, current_players: 1 })).toBe('leave_to_finish');
  });

  it.each<[string, Partial<RetiredOpenBoard>]>([
    ['an unread seat count', { liveSeats: null }],
    ['a missing seat count', { liveSeats: undefined }],
    ['an unread player count', { current_players: null }],
    ['a private held copy', { isPrivateHold: true }],
    ['a satellite feeder', { satellite_target_id: 'x' }],
    ['a legacy satellite feeder', { satellite_target: 'x' }],
    ['a Heads-Up', { tournament_type: 'SNG' }],
    ['a started game', { started_at: '2026-12-31T18:00:00Z' }],
    ['a running game', { status: 'RUNNING' }],
  ])('is never closed for %s', (_label, patch) => {
    expect(retiredOpenBoardAction({ ...open, ...patch })).toBe('leave_unknown');
  });
});
