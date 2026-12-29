/**
 * LAW: the platform keeps a lifetime record of six-card Omaha play, a PLO6 Horse decision record says what the
 * platform held on each live opponent (`kh`), and nothing a decision reads changed (PLO lane worker plo6mem31,
 * lead-26, 2026-12-25).
 *
 * ROOT CAUSE (docs/horse-root-causes.d/six-card-omaha-had-no-lifetime-profile.md). The lifetime store's family list
 * was written for PLO4/PLO5 (#11680) and widened to NLH (#11722). Six-card Omaha was never added: familyForVariant
 * answered null for 'plo6', so no PLO6 hand was applied to any profile, opponentKnowledgeHeldBySeat answered
 * undefined on every PLO6 decision (Dec 23 2026: `kh` on 0 of 5,312 PLO6 decisions, 98.6% of all decisions), and
 * the database's family check refused a 'plo6' row. One cause for both gaps.
 *
 * Pinned (each `OLD:` line says what the code before this change did, so the law fails on it):
 *   1  with the database accepting the family, an accepted PLO6 hand is counted in the PLO6 profile of everyone dealt
 *      in and saved as a family 'plo6' row. OLD: nothing was applied and nothing was saved.
 *   2  a PLO6 decision's `kh` is the PLO6 profile's hands by seat. OLD: undefined.
 *   3  PLO6 is its own family: a PLO6 hand never moves a PLO5 (or PLO4, NLH) profile and a PLO5 hand never moves a
 *      PLO6 profile; the PLO6 population row sets the PLO6 priors alone.
 *   4  no decision reads it: the HUD packet field, the one-record field and the read instants answer nothing for a
 *      PLO6 decision with every reason armed, exactly as before; the decision families are still plo4, plo5, nlh.
 *      AMENDED 2026-12-28 (shared memory swarm, countersigned by lead-28): "every reason" means every reason this
 *      law arms. The ONE-RECORD field may answer for a PLO6 decision through ONE new road only: an option named in
 *      OPPONENT_RECORD_SIX_CARD_CONSUMERS (OpponentHudStore.ts) that is not off. That list may now hold a reader;
 *      aSixCardOmahaDecisionCarriesTheSharedRecord.law.test.ts pins the road (nothing without a six-card consumer,
 *      whatever else is on; nothing without fitted six-card rates; a PLO4 / PLO5 / Hold'em packet holds no PLO6
 *      row). The HUD packet and the read instants still answer nothing for PLO6, with no exception.
 *   5  the player HUD is unchanged: the decision parser still refuses a PLO6 row, and the store hands the player
 *      HUD's recorder no parsed PLO6 hand (it counts PLO6 from its own format-only record).
 *   6  the store keeps PLO6 only when the DATABASE says it accepts it: an engine released before the migration
 *      applies, saves and counts no PLO6 hand (it is the build it was), and a PLO6 population row never moves the
 *      sync point the three decision families are caught up from.
 *   7  the migration widens the check and the three profile functions to 'plo6', adds the v3 page and the family
 *      list function, and leaves fn_opponent_hud_hands_page and _v2 as they are.
 *   8  the page with PLO6 hands (v3) is read only by a store that keeps PLO6, which then catches PLO6 hands up after
 *      a restart; a store that keeps the three families and the player HUD's catch-up read the page they always read
 *      (v2, then the first page function), call for call.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HUD_FAMILIES,
  HUD_STORE_FAMILIES,
  HUD_STORE_ONLY_FAMILIES,
  emptyHudProfile,
  familyForVariant,
  handRecordFromRow,
  isHudFamily,
  isHudStoreFamily,
  storeFamilyForVariant,
  storeHandRecordFromRow,
  validHudProfile,
  type HudFamily,
} from '../engine/opponentHud/OpponentHudProfile.js';
import {
  HUD_STORE_FAMILIES_RETRY_MS,
  OpponentHudStore,
  opponentHudReadInstantsBySeat,
  opponentHudSnapshotField,
  opponentKnowledgeHeldBySeat,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  supabaseHudDeps,
  takeOpponentHudParsedHand,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';

const ROOT = resolve(__dirname, '../../..');
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
/** one heads-up hand of `variant`: seat 1 raises, seat 2 folds (public fields only) */
function row(id: number, variant: string, a: number, b: number, at = T0 + id * 1000) {
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: variant,
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    players: [
      { seat: 1, userId: U(a), stack: 400, cards: ['As', 'Ks', 'Qs', 'Js', 'Ts', '9s'] },
      { seat: 2, userId: U(b), stack: 400, cards: ['2c', '3c', '4c', '5c', '6c', '7c'] },
    ],
    actions: [
      { seat: 1, userId: U(a), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(a), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'fold', amount: 0 },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(a), amount: 8 }],
  };
}
type World = OpponentHudStoreDeps & {
  tick(ms: number): void;
  upserts: { user_id: string; family: string; hands: number }[];
  stored: Map<string, HudStoredRow>;
  asked: number;
};
/** a database: `accepts` is what fn_opponent_hud_store_families answers (undefined: the function is not there) */
function world(accepts: readonly string[] | undefined | 'fails'): World {
  const stored = new Map<string, HudStoredRow>();
  stored.set('plo5|*', {
    user_id: '*',
    family: 'plo5',
    version: 1,
    hands: 0,
    wm_ms: T0,
    profile: { family: {}, stakes: {} },
  });
  let now = T0;
  const w: World = {
    stored,
    upserts: [],
    asked: 0,
    handsPage: undefined,
    async read(ids, family) {
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [];
    },
    async upsert(rows) {
      const refused: string[] = [];
      for (const r of rows as (HudStoredRow & { base_rev?: number })[]) {
        w.upserts.push({ user_id: r.user_id, family: r.family, hands: r.hands });
        // the database's own rule: a family outside its list is refused
        if (
          !(accepts === 'fails' || accepts === undefined ? HUD_FAMILIES : accepts).includes(
            r.family
          )
        ) {
          refused.push(`${r.family}|${r.user_id}`);
          continue;
        }
        const cur = stored.get(`${r.family}|${r.user_id}`);
        stored.set(`${r.family}|${r.user_id}`, { ...r, rev: (cur?.rev ?? 0) + 1 });
      }
      return refused;
    },
    now: () => now,
    tick(ms) {
      now += ms;
    },
    sleep: async () => undefined,
  };
  if (accepts !== undefined)
    w.storeFamilies = async () => {
      w.asked += 1;
      if (accepts === 'fails') throw new Error('down');
      return accepts;
    };
  return w;
}
const flush = () => new Promise((r) => setTimeout(r, 0));
async function armed(w: World): Promise<OpponentHudStore> {
  const store = new OpponentHudStore(w);
  store.setArmed(true);
  for (let i = 0; i < 20 && !store.lastActivation; i++) await flush();
  return store;
}
/** seat both players, let the loads land, play the hand */
async function play(store: OpponentHudStore, r: ReturnType<typeof row>): Promise<number> {
  const family = storeFamilyForVariant(r.game_variant);
  if (family)
    store.warm(
      r.players.map((p) => p.userId),
      family,
      'sit'
    );
  await flush();
  await flush();
  return store.onAcceptedHand(r);
}
const gs = (variant: string) => ({
  gameVariant: variant,
  gameMode: 'cash',
  stage: 'flop',
  bigBlind: 2,
  players: [
    { user_id: U(9), seat: 3 },
    { user_id: U(1), seat: 1 },
    { user_id: U(2), seat: 2 },
  ],
});

afterEach(() => setOpponentHudStoreForTest(null));

describe('the lifetime store keeps a six-card Omaha family', () => {
  it('1+2: a PLO6 hand is counted, saved as a plo6 row, and a PLO6 decision record says what the platform held', async () => {
    const w = world(HUD_STORE_FAMILIES);
    const store = await armed(w);
    setOpponentHudStoreForTest(store);
    expect(store.keeps('plo6')).toBe(true);
    // OLD: 0 profiles updated, no profile, no `kh`
    expect(await play(store, row(1, 'plo6', 1, 2))).toBe(2);
    expect(await play(store, row(2, 'plo6', 1, 2))).toBe(2);
    expect(store.profile(U(1), 'plo6')).toMatchObject({ family: 'plo6', hands: 2 });
    expect(opponentKnowledgeHeldBySeat(gs('plo6'), U(9))).toEqual([
      [1, 2],
      [2, 2],
    ]);
    // upper case and a seat event through the engine's own door read the same family
    expect(opponentKnowledgeHeldBySeat({ ...gs('PLO6') }, U(9))).toEqual([
      [1, 2],
      [2, 2],
    ]);
    warmOpponentHudSeats([U(3)], 'plo6', false, 'sit');
    await flush();
    await flush();
    expect(store.ready(U(3), 'plo6')).toBe(true);
    await store.persist(true);
    const saved = w.upserts.filter((r) => r.family === 'plo6');
    expect(saved.map((r) => r.user_id).sort()).toEqual([U(1), U(2)]);
    expect(w.stored.get(`plo6|${U(1)}`)).toMatchObject({ family: 'plo6', hands: 2 });
    expect(validHudProfile(w.stored.get(`plo6|${U(1)}`)!.profile)).toBe(true);
    // no dealt card is in the stored profile
    expect(JSON.stringify(w.stored.get(`plo6|${U(1)}`))).not.toMatch(/"As"|"7c"|cards/);
  });

  it('3: PLO6 is its own family, in profiles and in priors', async () => {
    const w = world(HUD_STORE_FAMILIES);
    w.stored.set('plo6|*', {
      user_id: '*',
      family: 'plo6',
      version: 1,
      hands: 0,
      wm_ms: T0 + 9_000_000,
      profile: { family: { 'pf.vpip': [0.78, 40] }, stakes: {} },
    });
    const store = await armed(w);
    await play(store, row(1, 'plo6', 1, 2));
    await play(store, row(2, 'plo5', 1, 2));
    await play(store, row(3, 'plo5', 1, 2));
    await play(store, row(4, 'plo4', 1, 2));
    await play(store, row(5, 'nlh', 1, 2));
    expect(store.profile(U(1), 'plo6')!.hands).toBe(1);
    expect(store.profile(U(1), 'plo5')!.hands).toBe(2);
    expect(store.profile(U(1), 'plo4')!.hands).toBe(1);
    expect(store.profile(U(1), 'nlh')!.hands).toBe(1);
    expect(store.profile(U(1), 'plo6')!.ids).not.toEqual(store.profile(U(1), 'plo5')!.ids);
    // the PLO6 population row is PLO6's alone
    expect(Object.keys(store.familyPriors('plo6'))).toEqual(['pf.vpip']);
    expect(store.familyPriors('plo5')).toEqual({});
    expect(store.familyPriors('plo4')).toEqual({});
    // a record of one family is refused by a profile of another, whatever the two are
    const rec = storeHandRecordFromRow(row(9, 'plo6', 1, 2));
    expect(typeof rec).toBe('object');
    expect((rec as { family: HudFamily }).family).toBe('plo6');
  });

  it('4: no decision reads it: every decision-facing field answers nothing for PLO6, every reason armed', async () => {
    expect([...HUD_FAMILIES]).toEqual(['plo4', 'plo5', 'nlh']);
    expect([...HUD_STORE_ONLY_FAMILIES]).toEqual(['plo6']);
    expect([...HUD_STORE_FAMILIES]).toEqual(['plo4', 'plo5', 'nlh', 'plo6']);
    expect(familyForVariant('plo6')).toBeNull();
    expect(isHudFamily('plo6')).toBe(false);
    expect(isHudStoreFamily('plo6')).toBe(true);
    for (const f of HUD_FAMILIES) expect(storeFamilyForVariant(f)).toBe(familyForVariant(f));
    for (const v of ['plo8', 'flh', 'flo8', 'pineapple', 'short_deck', '', null, 6])
      expect(storeFamilyForVariant(v)).toBeNull();
    const w = world(HUD_STORE_FAMILIES);
    const store = new OpponentHudStore(w);
    store.setOmahaConsumer(true);
    store.setNlhRiverConsumer(true);
    store.setNlhTurnConsumer(true);
    store.setNlhFlopConsumer(true);
    store.setNlhPreflopConsumer(true);
    store.setNlhTournamentConsumer(true);
    store.setRecordReason(true);
    store.setArmed(true);
    for (let i = 0; i < 20 && !store.lastActivation; i++) await flush();
    setOpponentHudStoreForTest(store);
    await play(store, row(1, 'plo6', 1, 2));
    await play(store, row(2, 'plo5', 1, 2));
    expect(store.profile(U(1), 'plo6')!.hands).toBe(1);
    for (const stage of ['preflop', 'flop', 'turn', 'river'])
      for (const mode of ['cash', 'tournament']) {
        const g = { ...gs('plo6'), stage, gameMode: mode };
        expect(opponentHudSnapshotField(g, U(9), T0)).toEqual({});
        expect(opponentRecordSnapshotField(g, U(9))).toEqual({});
        expect(opponentHudReadInstantsBySeat(g, U(9), true)).toBeUndefined();
      }
    // the control: the same calls answer for PLO5, so the empty PLO6 answers above are not an unarmed store
    expect(opponentHudSnapshotField(gs('plo5'), U(9), T0).opponentHud).toBeDefined();
    const rec5 = opponentRecordSnapshotField(gs('plo5'), U(9)).opponentRecord;
    expect(rec5).toBeDefined();
    // and a PLO5 decision's one-record packet holds no PLO6 row: its marks and rows are the three families'
    expect(JSON.stringify(rec5)).not.toContain('plo6');
    // a seat event at a PLO6 table never warms another family for the one record
    warmOpponentHudSeats([U(7)], 'plo6', false, 'sit');
    await flush();
    await flush();
    expect(store.ready(U(7), 'plo6')).toBe(true);
    for (const f of HUD_FAMILIES) expect(store.ready(U(7), f)).toBe(false);
  });

  it('5: the player HUD is unchanged: its parser refuses PLO6 and no parsed PLO6 hand is handed to its recorder', async () => {
    expect(handRecordFromRow(row(1, 'plo6', 1, 2))).toBe('not_plo45');
    const w = world(HUD_STORE_FAMILIES);
    const store = await armed(w);
    setOpponentHudStoreForTest(store);
    const six = row(1, 'plo6', 1, 2);
    await play(store, six);
    expect(takeOpponentHudParsedHand(six.id)).toBeNull();
    const five = row(2, 'plo5', 1, 2);
    await play(store, five);
    expect(takeOpponentHudParsedHand(five.id)?.rec.family).toBe('plo5');
    const families = readFileSync(
      resolve(ROOT, 'server/src/services/playerHud/PlayerHudFamilies.ts'),
      'utf8'
    );
    expect(families).toMatch(/PLAYER_HUD_FORMAT_ONLY_FAMILIES = \[\s*'plo6',/);
    expect(families).toContain('...HUD_FAMILIES,');
    expect(families).not.toContain('HUD_STORE_FAMILIES');
  });

  it('6: without the database`s word the store is the build it was, and PLO6 never moves the sync point', async () => {
    for (const accepts of [undefined, 'fails', ['plo4', 'plo5', 'nlh']] as const) {
      const w = world(accepts);
      const store = await armed(w);
      setOpponentHudStoreForTest(store);
      expect(store.keeps('plo6')).toBe(false);
      expect(await play(store, row(1, 'plo6', 1, 2))).toBe(0);
      expect(store.profile(U(1), 'plo6')).toBeNull();
      expect(store.stats()).toMatchObject({ ready: 0, loading: 0, ring: 0 });
      expect(opponentKnowledgeHeldBySeat(gs('plo6'), U(9))).toBeUndefined();
      expect(await play(store, row(2, 'plo5', 1, 2))).toBe(2);
      await store.persist(true);
      expect(w.upserts.some((r) => r.family === 'plo6')).toBe(false);
      setOpponentHudStoreForTest(null);
    }
    // the migration lands while the engine runs: the next alert tick after the retry interval asks again
    let accepts: readonly string[] = ['plo4', 'plo5', 'nlh'];
    const w = world([]);
    w.storeFamilies = async () => {
      w.asked += 1;
      return accepts;
    };
    const store = await armed(w);
    expect(store.keeps('plo6')).toBe(false);
    const askedAtBoot = w.asked;
    store.tickAlerts();
    await flush();
    expect(w.asked).toBe(askedAtBoot);
    accepts = HUD_STORE_FAMILIES;
    w.tick(HUD_STORE_FAMILIES_RETRY_MS);
    store.tickAlerts();
    await flush();
    await flush();
    expect(w.asked).toBe(askedAtBoot + 1);
    expect(store.keeps('plo6')).toBe(true);
    expect(await play(store, row(3, 'plo6', 1, 2))).toBe(2);
    // the family is withdrawn (a rollback): its warm profiles are dropped, never saved into a refusal
    accepts = ['plo4', 'plo5', 'nlh'];
    await store.refreshStoreFamilies();
    expect(store.keeps('plo6')).toBe(false);
    expect(store.profile(U(1), 'plo6')).toBeNull();
    // the sync point: a PLO6 population row newer than every other row does not move it
    const s = world(HUD_STORE_FAMILIES);
    s.stored.set('plo6|*', {
      user_id: '*',
      family: 'plo6',
      version: 1,
      hands: 0,
      wm_ms: T0 + 86_400_000,
      profile: { family: {}, stakes: {} },
    });
    const st = new OpponentHudStore(s);
    expect(await st.loadPriors()).toBe(T0);
    // and a PLO6 read that fails does not stop the three families' activation
    const f = world(HUD_STORE_FAMILIES);
    const read = f.read.bind(f);
    f.read = async (ids, family, signal) => {
      if (family === 'plo6') throw new Error('down');
      return read(ids, family, signal);
    };
    const fs = await armed(f);
    expect(fs.lastActivation).not.toBeNull();
  });

  it('7: the migration widens the family, adds v3 and the family list, and leaves the two older pages alone', async () => {
    const dir = resolve(ROOT, 'supabase/migrations');
    const name = readdirSync(dir).find((n) =>
      n.endsWith('_the_lifetime_store_keeps_a_six_card_omaha_family.sql')
    );
    expect(name).toBeDefined();
    const sql = readFileSync(resolve(dir, name!), 'utf8');
    const code = sql
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('--'))
      .join('\n');
    const list = HUD_STORE_FAMILIES.map((f) => `'${f}'`);
    expect(code).toContain(`CHECK (family IN (${list.join(', ')})) NOT VALID`);
    expect(code).toContain('VALIDATE CONSTRAINT opponent_hud_profiles_family_check');
    expect(code).toContain(`SELECT ARRAY[${list.join(', ')}]::text[]`);
    // every family list in a function body is the widened one
    const lists = code.match(/IN \('plo4'[^)]*\)/g) ?? [];
    expect(lists).toHaveLength(5);
    for (const l of lists) expect(l.replace(/\s+/g, '')).toBe(`IN(${list.join(',')})`);
    for (const fn of ['read', 'recent', 'upsert'])
      expect(code).toContain(`CREATE OR REPLACE FUNCTION public.fn_opponent_hud_profiles_${fn}(`);
    expect(code).toContain('CREATE FUNCTION public.fn_opponent_hud_hands_page_v3(');
    expect(code).toContain('CREATE FUNCTION public.fn_opponent_hud_store_families()');
    expect(code).not.toMatch(/FUNCTION public\.fn_opponent_hud_hands_page(_v2)?\(/);
    // service_role only, each of the five
    const fns = code.match(/(?:CREATE OR REPLACE|CREATE) FUNCTION public\.(fn_[a-z0-9_]+)/g) ?? [];
    expect(fns).toHaveLength(5);
    for (const f of fns) {
      const n = f.split('public.')[1];
      expect(code).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${n}\\([^;]*FROM PUBLIC, anon, authenticated;`)
      );
      expect(code).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${n}\\([^;]*TO service_role;`)
      );
    }
    // the page returns public fields only: a player is seat, userId and stack, and the one card source is the reveal
    const v3 = code.slice(code.indexOf('fn_opponent_hud_hands_page_v3('));
    expect(v3).toContain(
      "jsonb_build_object('seat', p->'seat', 'userId', p->'userId', 'stack', p->'stack')"
    );
    expect(v3).toContain("WHERE e->>'mucked' = 'false'");
    expect(v3).not.toMatch(/p->'cards'|table_hole_cards/);
    expect(sql.split(/^BEGIN;$/m)).toHaveLength(2);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    // a missing family function means the three decision families
    const missing = { code: 'PGRST202', message: 'no such function' };
    const none = supabaseHudDeps({
      rpc: () => ({ abortSignal: async () => ({ data: null, error: missing, status: 404 }) }),
    });
    expect(await none.storeFamilies!(new AbortController().signal)).toEqual([]);
    const named = supabaseHudDeps({
      rpc: () => ({
        abortSignal: async () => ({ data: ['plo4', 'plo5', 'nlh', 'plo6', 7], error: null }),
      }),
    });
    expect(await named.storeFamilies!(new AbortController().signal)).toEqual([
      'plo4',
      'plo5',
      'nlh',
      'plo6',
    ]);
    expect(emptyHudProfile(U(1), 'plo6').family).toBe('plo6');
  });
  it('8: the page with PLO6 hands is read only by a store that keeps PLO6; every other reader reads the page it always read', async () => {
    const hands = [row(70_001, 'plo6', 1, 2, T0 - 30_000), row(70_002, 'plo5', 1, 2, T0 - 20_000)];
    const pager = (rows: ReturnType<typeof row>[], calls: { n: number }) => {
      return async (afterAt: string, afterId: string, limit: number) => {
        calls.n += 1;
        return rows
          .filter((r) => r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId))
          .slice(0, limit);
      };
    };
    const boot = (accepts: readonly string[] | undefined) => {
      const w = world(accepts);
      w.stored.get('plo5|*')!.wm_ms = T0 - 60_000;
      const three = { n: 0 };
      const four = { n: 0 };
      // the older page holds the three decision families' hands; v3 holds the PLO6 hand as well
      w.handsPage = pager(
        hands.filter((h) => h.game_variant !== 'plo6'),
        three
      );
      w.storeHandsPage = pager(hands, four);
      return { w, three, four };
    };
    // a store that keeps PLO6: the hands played while the engine was down are caught up from v3, PLO6 included
    const kept = boot(HUD_STORE_FAMILIES);
    const store = await armed(kept.w);
    expect(kept.four.n).toBeGreaterThan(0);
    expect(kept.three.n).toBe(0);
    expect(store.profile(U(1), 'plo6')?.hands).toBe(1);
    expect(store.profile(U(1), 'plo5')?.hands).toBe(1);
    // a store the database has not named PLO6 to: v3 is never asked, the older page is read as before
    for (const accepts of [undefined, ['plo4', 'plo5', 'nlh']] as const) {
      const old = boot(accepts);
      const before = await armed(old.w);
      expect(old.four.n).toBe(0);
      expect(old.three.n).toBeGreaterThan(0);
      expect(before.profile(U(1), 'plo6')).toBeNull();
      expect(before.profile(U(1), 'plo5')?.hands).toBe(1);
    }
    // the production readers, call for call
    const called: string[] = [];
    const missing = { code: 'PGRST202', message: 'no such function' };
    const client = (installed: readonly string[]) => ({
      rpc(fn: string) {
        called.push(fn);
        const answer = installed.includes(fn)
          ? { data: [], error: null, status: 200 }
          : { data: null, error: missing, status: 404 };
        return { abortSignal: async () => answer };
      },
    });
    const signal = new AbortController().signal;
    const all = [
      'fn_opponent_hud_hands_page_v3',
      'fn_opponent_hud_hands_page_v2',
      'fn_opponent_hud_hands_page',
    ];
    // `handsPage` (the store without PLO6, and the player HUD): v2, and the first page function when v2 is missing
    await supabaseHudDeps(client(all)).handsPage!('2026-12-25T00:00:00Z', H(0), 10, signal);
    expect(called.splice(0)).toEqual(['fn_opponent_hud_hands_page_v2']);
    await supabaseHudDeps(client(all.slice(2))).handsPage!(
      '2026-12-25T00:00:00Z',
      H(0),
      10,
      signal
    );
    expect(called.splice(0)).toEqual([
      'fn_opponent_hud_hands_page_v2',
      'fn_opponent_hud_hands_page',
    ]);
    // `storeHandsPage`: v3, and the same older chain when v3 is missing
    await supabaseHudDeps(client(all)).storeHandsPage!('2026-12-25T00:00:00Z', H(0), 10, signal);
    expect(called.splice(0)).toEqual(['fn_opponent_hud_hands_page_v3']);
    await supabaseHudDeps(client(all.slice(2))).storeHandsPage!(
      '2026-12-25T00:00:00Z',
      H(0),
      10,
      signal
    );
    expect(called.splice(0)).toEqual(all);
    // the player HUD's catch-up takes `handsPage` and never the page with the store-only families
    const hud = readFileSync(
      resolve(ROOT, 'server/src/services/playerHud/PlayerHudFormatStore.ts'),
      'utf8'
    );
    expect(hud).toContain('...(lifetime.handsPage ? { handsPage: lifetime.handsPage } : {}),');
    expect(hud).not.toContain('storeHandsPage');
  });
});
