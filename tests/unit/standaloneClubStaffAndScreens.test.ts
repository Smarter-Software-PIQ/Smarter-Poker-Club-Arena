import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLUB_PICTURE,
  clubPictures,
  takePicturesOff,
  clubProblems,
  tomorrow,
} from '../../scripts/ci/standalone-club-create-case.mjs';
import {
  putRolesBack,
  refusedBy,
  removeAndBringBack,
  rolesAreBack,
} from '../../scripts/ci/standalone-club-roles-case.mjs';

const CLUB = 'club';
const owner = { userId: 'owner', token: 'owner-token' };
const players = ['a', 'b', 'c'].map((userId) => ({ userId }));

describe('the roles part of the club certificate', () => {
  it('takes only the door’s own refusal for a refusal', () => {
    expect(refusedBy({ status: 403, body: { message: 'NOT_AUTHORIZED: no' } }, /NOT_AUTH/)).toBe(
      true
    );
    expect(
      refusedBy({ status: 200, body: { success: false, error: 'not permitted' } }, /not permitted/)
    ).toBe(true);
    // A broken door, a dead one, another reason, and a yes are not.
    expect(refusedBy({ status: 500, body: { message: 'NOT_AUTHORIZED' } }, /NOT_AUTH/)).toBe(false);
    expect(refusedBy({ status: 0, body: null }, /./)).toBe(false);
    expect(refusedBy({ status: 400, body: { message: 'bad amount' } }, /NOT_AUTH/)).toBe(false);
    expect(refusedBy({ status: 200, body: { ok: true, reason: 'x' } }, /./)).toBe(false);
  });

  /** A club of three, and the doors that change it. */
  type Row = { role: string; upline: string; float: number; chips?: number; gone?: boolean };
  const club = (rows: Record<string, Row>, broken: string[] = []) => {
    const asked: string[] = [];
    const notes: Array<[string, boolean]> = [];
    const svc = async (path: string) =>
      Object.entries(rows).map(([user_id, row]) =>
        path.startsWith('agents')
          ? { user_id, agent_wallet_balance: row.float }
          : {
              user_id,
              role: row.role,
              agent_id: row.upline,
              chip_balance: row.chips ?? 8,
              membership_lifecycle_status: row.gone ? 'departed' : 'active',
            }
      );
    const rpc = async (_token: string, door: string, args: Record<string, unknown>) => {
      asked.push(door);
      if (broken.includes(door)) return { status: 200, body: { success: false, error: 'broken' } };
      const target = rows[args.p_user_id as string];
      if (door === 'fn_remove_settled_club_member') {
        // The real door: nobody leaves with chips.
        if (target.chips !== 0) return { status: 200, body: { success: false, error: 'settle' } };
        target.gone = true;
      }
      if (door === 'fn_bring_back_club_member') target.gone = false;
      if (door === 'fn_cashier_batch_transfer')
        for (const item of args.p_items as { user_id: string; amount: number }[])
          rows[item.user_id].chips = (rows[item.user_id].chips ?? 0) + item.amount;
      if (door === 'fn_club_wallet_claim_back' && args.p_source === 'player_wallet')
        rows[args.p_from_user_id as string].chips = 0;
      if (door === 'fn_assign_player_to_agent')
        rows[args.p_player_user_id as string].upline = args.p_agent_user_id as string;
      if (door === 'fn_club_wallet_claim_back') rows[args.p_from_user_id as string].float = 0;
      if (door === 'fn_club_set_member_role') {
        const row = rows[args.p_user_id as string];
        const led = Object.values(rows).some((one) => one.upline === args.p_user_id);
        // What the real door refuses: a player with an agent wallet or a downline.
        if (row.float > 0 || led) return { status: 200, body: { success: false, error: 'settle' } };
        row.role = args.p_role as string;
      }
      return { status: 200, body: { success: true } };
    };
    const note = (name: string, ok: boolean) => void notes.push([name, ok]);
    return {
      asked,
      notes,
      remove: () =>
        removeAndBringBack({ svc, rpc, clubId: CLUB, owner, player: players[2], step: note }),
      run: () => putRolesBack({ svc, rpc, clubId: CLUB, owner, players, note }),
    };
  };

  it('puts back a run that died with an agent, its player and its chips', async () => {
    const { asked, notes, run } = club({
      a: { role: 'co_owner', upline: 'owner', float: 0 },
      b: { role: 'agent', upline: 'owner', float: 0.05 },
      c: { role: 'player', upline: 'b', float: 0 },
    });
    await run();
    expect(asked).toEqual([
      'fn_assign_player_to_agent',
      'fn_club_wallet_claim_back',
      'fn_club_set_member_role',
      'fn_club_set_member_role',
    ]);
    expect(notes.at(-1)).toEqual(['every role is put back', true]);
    expect(notes.every(([, ok]) => ok)).toBe(true);
  });

  it('removes a player and has him back as he was, with his chips', async () => {
    const c: Row = { role: 'player', upline: 'owner', float: 0, chips: 8 };
    const { asked, notes, remove } = club({ c });
    await remove();
    expect(asked).toEqual([
      'fn_club_wallet_claim_back',
      'fn_remove_settled_club_member',
      'fn_bring_back_club_member',
      'fn_cashier_batch_transfer',
    ]);
    expect(notes.map(([, ok]) => ok)).toEqual([true, true, true]);
    expect(c).toMatchObject({ gone: false, chips: 8 });
  });

  it('fails when he is not back, and the next run brings him back first', async () => {
    const c: Row = { role: 'player', upline: 'owner', float: 0, chips: 0 };
    const stuck = club({ c }, ['fn_bring_back_club_member']);
    await stuck.remove();
    expect(stuck.notes.map(([, ok]) => ok)).toEqual([true, false]);
    const next = club({ c });
    await next.run();
    expect(next.asked).toEqual(['fn_bring_back_club_member']);
    expect(next.notes.at(-1)).toEqual(['every role is put back', true]);
  });

  it('changes nothing in a club with nothing to put back', async () => {
    const row = { role: 'player', upline: 'owner', float: 0 };
    const { asked, notes, run } = club({ a: { ...row }, b: { ...row }, c: { ...row } });
    await run();
    expect([asked, notes]).toEqual([[], []]);
    // The first run asks before anybody has joined.
    expect(rolesAreBack([{ role: null, upline: null, float: 0 }], 'owner')).toBe(true);
  });
});

describe('the screens part of the club certificate', () => {
  const asked = { ownerId: 'owner', name: 'Cert', description: 'A test' };
  const made = {
    owner_id: 'owner',
    union_id: null,
    lifecycle_status: 'active',
    name: 'Cert',
    description: 'A test',
    is_public: false,
    logo_url: 'https://x/storage/v1/object/public/club-assets/club-logos/o/1%20a.webp?v=1',
    card_image_url: 'https://x/storage/v1/object/public/club-assets/club-cards/1.webp',
  };
  // January 1, 2027: four closed clubs named pictures that were gone, and every
  // player who had been in them asked for the files each time Messenger opened.
  it('takes the pictures off the club before the files go, or leaves both', async () => {
    const did: unknown[] = [];
    const taken = (ok: boolean) =>
      takePicturesOff({
        club: { ...made, id: 'club' },
        owner: {
          patch: async (path: string, row: object) => (did.push([path, row]), { ok, status: 403 }),
        },
        remove: async (files: string[]) => void did.push(files),
      } as never);
    await taken(true);
    expect(did).toEqual([
      ['clubs?id=eq.club', { logo_url: null, avatar_url: null, card_image_url: null }],
      clubPictures(made),
    ]);
    did.length = 0;
    await expect(taken(false)).rejects.toThrow('kept its pictures (403)');
    expect(did).toHaveLength(1);
  });

  it('names what is wrong with a new club, and the pictures to remove with it', () => {
    expect(clubProblems({ club: made, ...asked })).toEqual([]);
    expect(clubProblems({ club: null, ...asked })).toHaveLength(1);
    for (const change of [
      { union_id: 'u' },
      { is_public: true },
      { logo_url: '/club-logos/spade.webp' },
      { name: 'Other' },
    ])
      expect(clubProblems({ club: { ...made, ...change }, ...asked })).toHaveLength(1);
    expect(clubPictures(made)).toEqual(['club-logos/o/1 a.webp', 'club-cards/1.webp']);
    expect(clubPictures({ logo_url: '/club-logos/spade.webp', card_image_url: null })).toEqual([]);
  });

  it('uploads a picture that is there, and starts tomorrow on the Chicago clock', () => {
    expect(existsSync(CLUB_PICTURE)).toBe(true);
    expect(tomorrow(Date.parse('2027-01-01T05:30:00Z'))).toBe('2027-01-01');
  });

  // The certificate runs once a day on production. A label that was renamed in
  // the app is found here first.
  it.each([
    [
      'src/components/modals/CreateClubModal.tsx',
      [
        'Customize Club (Optional)',
        'Club Name',
        'Description (Optional)',
        'Custom Club Logo Preview',
        'Discoverable In Club Arena',
        'I Confirm I Can Manage This Club And Accept The Club Arena Terms.',
      ],
    ],
    [
      'src/components/club/GameCreationActions.tsx',
      ['Create Games', 'Add Table', "label: 'Event'"],
    ],
    ['src/pages/CreateTablePage.tsx', ['Choose Game Type', 'create-table-page__game-card']],
    [
      'src/components/cash/CashGameCreateFlow.tsx',
      [
        'data-step="template"',
        'data-step="variant"',
        'data-step="mode"',
        'data-step="stakes"',
        'data-step="handedness"',
        'Manual Individual Table',
        'aria-label="Game Name"',
      ],
    ],
    [
      'src/components/club/CreateTournamentModal.tsx',
      [
        'aria-label="Create Game"',
        'id="tournament-name"',
        'id="tournament-buy-in"',
        'id="tournament-start-time-mode"',
        'aria-label="Tournament Start Date"',
        'aria-label="Tournament Start Time"',
        "'Create Tournament'",
      ],
    ],
  ])('finds every control it presses in %s', (file, controls) => {
    const source = readFileSync(file, 'utf8');
    expect(controls.filter((control) => !source.includes(control))).toEqual([]);
  });
});
