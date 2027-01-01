import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { TableInfo } from '../types.js';
import { readRiverCertificationLimit } from './RiverCertification.js';

const table: TableInfo = {
  id: 'fixture-table',
  name: 'Cert RH',
  club_id: 'fixture-club',
  arena: { id: 'fixture-club', kind: 'chip_club', asset: 'chips' },
  game_variant: 'nlh',
  small_blind: 0.05,
  big_blind: 0.1,
  max_players: 6,
};
const club = {
  id: table.club_id,
  name: 'Cert RH 01234567',
  description: 'River Peel certification club (reserved certification accounts only)',
  owner_id: 'reserved-owner',
  asset: 'chips',
  is_public: false,
  is_platform: false,
  union_id: null,
  is_union: false,
};
const grant = {
  user_id: club.owner_id,
  operator: 'Club Arena river certification',
  ended_at: null,
  expires_at: '2026-12-29T05:00:00Z',
};
function fixture(overrides: Record<string, unknown> = {}, failed = '') {
  const records: Record<string, unknown> = {
    clubs: club,
    ca_certification_vip_grants: grant,
    cash_hand_participant_manifests: [],
    ...overrides,
  };
  const eq = vi.fn();
  const from = vi.fn((relation: string) => {
    const read = async () => ({
      data: records[relation],
      error: failed === relation ? new Error('offline') : null,
    });
    return {
      select: () => ({
        eq: (key: string, value: string) => {
          eq(relation, key, value);
          return { maybeSingle: read, limit: read };
        },
      }),
    };
  });
  const db = { from } as unknown as Parameters<typeof readRiverCertificationLimit>[0];
  return {
    from,
    eq,
    read: (info = table, prior = false) => readRiverCertificationLimit(db, info, prior),
  };
}

describe('only a reserved river cash certification has a final deal', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T04:00:00Z'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does no work for regular cash, tournaments or union tables', async () => {
    const f = fixture();
    for (const info of [
      { ...table, name: 'Regular cash' },
      { ...table, tournament_id: 'event' },
      { ...table, union_id: 'union' },
      { ...table, arena: undefined },
    ])
      expect(await f.read(info)).toBeNull();
    expect(f.from).not.toHaveBeenCalled();
  });
  it('requires the exact private club and the service-only grant for its owner', async () => {
    for (const overrides of [
      { clubs: { ...club, is_public: true } },
      {
        clubs: {
          ...club,
          description: 'Rabbit hunt certification club (reserved certification accounts only)',
        },
      },
      { ca_certification_vip_grants: null },
      { ca_certification_vip_grants: { ...grant, user_id: 'other' } },
      { ca_certification_vip_grants: { ...grant, operator: 'other' } },
    ])
      expect(await fixture(overrides).read()).toBeNull();
    const f = fixture();
    expect(await f.read()).toBe(2);
    expect(f.eq.mock.calls).toEqual([
      ['clubs', 'id', table.club_id],
      ['ca_certification_vip_grants', 'op_id', 'rh-cert-vip-reserved-owner'],
      ['cash_hand_participant_manifests', 'table_id', table.id],
    ]);
  });
  it('never resets the budget after a restart, interrupted deal or grant expiry', async () => {
    expect(await fixture().read(table, true)).toBe(0);
    for (const overrides of [
      { cash_hand_participant_manifests: [{ hand_number: 63688933 }] },
      { ca_certification_vip_grants: { ...grant, ended_at: '2026-12-29T03:59:00Z' } },
      { ca_certification_vip_grants: { ...grant, expires_at: '2026-12-29T04:00:00Z' } },
      { ca_certification_vip_grants: { ...grant, expires_at: '1970-01-01T00:00:00Z' } },
    ])
      expect(await fixture(overrides).read()).toBe(0);
  });
  it.each(['clubs', 'ca_certification_vip_grants', 'cash_hand_participant_manifests'])(
    'does not treat an unavailable %s read as permission to restart',
    async (relation) => {
      await expect(fixture({}, relation).read()).rejects.toThrow('offline');
    }
  );
});
