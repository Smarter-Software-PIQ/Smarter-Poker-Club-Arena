/**
 * A PROFILE FIELD AN ENGINE DOES NOT KNOW IS CARRIED THROUGH, NEVER READ AS AN EMPTY PLAYER (rejam38, 2026-12-25).
 *
 * Runs the REAL lifetime store and profile code of the engine tree at `treeRoot` (the current tree in the law test;
 * the previous release's tree in scripts/ops/hud-profile-field-previous-release-proof.sh) against a stored profile
 * that carries a top-level field: load it, count an accepted hand into it, save it, and read what was saved.
 * Proves, for each given value of the field: the player is NOT read as empty (his lifetime hands are there), the new
 * hand is counted, and the saved profile holds the field exactly as it was stored.
 *
 *   cd server && npx tsx scripts/shown-jam-tiers/unknown-field-probe.mts <engine tree root>
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface ProbeResult {
  field: string;
  loadedHands: number;
  savedHands: number;
  preserved: boolean;
  ok: boolean;
}
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
const hand = (id: number, a: number, b: number, at: number) => ({
  id: H(id),
  created_at: new Date(at).toISOString(),
  game_variant: 'nlh',
  tournament_id: null,
  big_blind: 2,
  button_seat: 1,
  players: [
    { seat: 1, userId: U(a), stack: 400 },
    { seat: 2, userId: U(b), stack: 400 },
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
});

/** The values the field is tried with: the record as this lane writes it, and shapes no engine recognises. */
export const PROBE_VALUES: readonly [string, unknown][] = [
  ['eighteen counts', [3, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9]],
  ['a longer record of a later release', Array.from({ length: 24 }, (_, i) => i)],
  ['an object of a later release', { v: 2, counts: { a: 1 }, note: 'kept' }],
  ['a string', 'not a record'],
];

export async function probeUnknownProfileField(
  treeRoot: string,
  fieldName = 'sj'
): Promise<ProbeResult[]> {
  const at = (p: string) => pathToFileURL(resolve(treeRoot, p)).href;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const P: any = await import(at('server/src/engine/opponentHud/OpponentHudProfile.ts'));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const St: any = await import(at('server/src/services/OpponentHudStore.ts'));
  const out: ProbeResult[] = [];
  for (const [label, value] of PROBE_VALUES) {
    const LIFETIME = 25;
    const p = P.emptyHudProfile(U(1), 'nlh');
    for (let i = 0; i < LIFETIME; i++)
      P.applyHudHand(p, P.handRecordFromRow(hand(10_000 + i, 1, 99, T0 - 86_400_000 + i * 1000)));
    p[fieldName] = JSON.parse(JSON.stringify(value));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const stored = new Map<string, any>();
    for (const fam of ['plo4', 'plo5', 'nlh'])
      stored.set(`${fam}|*`, {
        user_id: '*',
        family: fam,
        version: 1,
        hands: 0,
        wm_ms: T0,
        profile: { family: {}, stakes: {} },
      });
    stored.set(`nlh|${U(1)}`, {
      user_id: U(1),
      family: 'nlh',
      version: 1,
      hands: p.hands,
      wm_ms: p.wm,
      rev: 4,
      // as the database returns it: plain JSON
      profile: JSON.parse(JSON.stringify(p)),
    });
    const deps = {
      handsPage: undefined,
      async read(ids: string[], family: string) {
        return ids.flatMap((u) => {
          const r = stored.get(`${family}|${u}`);
          return r ? [r] : [];
        });
      },
      async recent() {
        return [...stored.values()];
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async upsert(rows: any[]) {
        const refused: string[] = [];
        for (const r of rows) {
          const cur = stored.get(`${r.family}|${r.user_id}`);
          const special = r.user_id === '*' || r.user_id === '#sync';
          if (special ? cur !== undefined && cur.hands > r.hands : r.base_rev !== (cur?.rev ?? 0))
            refused.push(`${r.family}|${r.user_id}`);
          else
            stored.set(`${r.family}|${r.user_id}`, {
              ...JSON.parse(JSON.stringify(r)),
              rev: (cur?.rev ?? 0) + 1,
            });
        }
        return refused;
      },
      now: () => T0,
    };
    const store = new St.OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(1)], 'nlh', 'sit');
    await new Promise((r) => setTimeout(r, 0));
    const loadedHands = store.profile(U(1), 'nlh')?.hands ?? -1;
    store.onAcceptedHand(hand(1, 1, 2, T0 + 1000));
    await store.persist();
    const saved = stored.get(`nlh|${U(1)}`);
    const preserved =
      JSON.stringify(saved?.profile?.[fieldName]) === JSON.stringify(value) && saved?.rev === 5;
    const savedHands = saved?.hands ?? -1;
    out.push({
      field: label,
      loadedHands,
      savedHands,
      preserved,
      ok: loadedHands === LIFETIME && savedHands === LIFETIME + 1 && preserved,
    });
    store.setArmed(false);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = process.argv[2];
  if (!root) {
    console.error('usage: unknown-field-probe.mts <engine tree root>');
    process.exit(2);
  }
  const res = await probeUnknownProfileField(root);
  for (const r of res)
    console.log(
      `${r.ok ? 'PASS' : 'FAIL'} ${r.field}: loaded ${r.loadedHands} lifetime hands (25 expected), saved ${r.savedHands} (26 expected), field carried through unchanged: ${r.preserved}`
    );
  process.exit(res.every((r) => r.ok) ? 0 : 1);
}
