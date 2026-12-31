/**
 * WHAT ONE HORSE DECISION COSTS THE THREAD THAT DEALS (2026-12-31).
 *
 *   npx tsx scripts/bench-horse-request-main-thread.ts <profiles.json> [server dir]
 *
 * <profiles.json>: rows of opponent_hud_profiles ({ user_id, family, profile }), at least nine players. Plays
 * nine-handed hands in which every player decides in turn (packets, decision key, size allowance, detached copy,
 * post) and every player's lifetime record changes between hands. Prints the milliseconds per decision of each step
 * and a digest of every decision key, so two checkouts can be compared: the digest must be equal.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MessageChannel } from 'node:worker_threads';

type Row = { user_id: string; family: string; profile: { hands: number; wm: number } };
const root = resolve(process.argv[3] ?? '.', 'src');
const { OpponentHudStore } = await import(`${root}/services/OpponentHudStore.ts`);
const { buildHorseDecisionKey } = await import(`${root}/engine/horseDecision/protocol.ts`);
const { horseRequestAllowanceMetrics } = await import(
  `${root}/engine/horseDecision/requestRetentionBudget.ts`
);
const { detachPlain } = await import(`${root}/lib/detachPlain.ts`);
const text = readFileSync(process.argv[2]!, 'utf8');
const rows = JSON.parse(text) as Row[];
const users = [...new Set(rows.map((r) => r.user_id))].sort().slice(0, 9);
const T0 = 1_798_700_000_000;
const store = new OpponentHudStore({ now: () => T0 } as never) as unknown as {
  cache: Map<string, { state: string; profile: Row['profile']; seq: number }>;
  recordPacketFor(i: unknown): object;
  packetFor(i: unknown): object;
};
Object.assign(store, { armedState: true, recordArmedState: true, horseArmedState: true });
for (const r of rows)
  store.cache.set(`${r.family}|${r.user_id}`, {
    state: 'ready',
    profile: r.profile,
    seq: 0,
    dirty: false,
    rev: 1,
  } as never);

const channel = new MessageChannel();
channel.port2.on('message', () => {});
const spent: Record<string, number> = { packets: 0, key: 0, size: 0, copy: 0, post: 0 };
const timed = <T>(step: string, fn: () => T): T => {
  const at = process.cpuUsage();
  const out = fn();
  const used = process.cpuUsage(at);
  spent[step]! += (used.user + used.system) / 1000;
  return out;
};
const digest = createHash('sha256');
const HANDS = 260;
const WARM = 60;
let decisions = 0;
for (let hand = 0; hand < HANDS; hand++) {
  if (hand === WARM) for (const k of Object.keys(spent)) spent[k] = 0;
  const family = ['nlh', 'plo4', 'plo5'][hand % 3]!;
  const mode = hand % 2 ? 'tournament' : 'cash';
  const history: unknown[] = [];
  for (let d = 0; d < 14; d++) {
    const heroId = users[d % users.length]!;
    const street = d < 9 ? 'preflop' : 'flop';
    history.push({ seat: d % 9, userId: heroId, action: 'raise', amount: d * 2.5, stage: street });
    const packets = timed('packets', () => ({
      ...store.recordPacketFor({
        family,
        mode,
        size: 'full',
        speed: 'table',
        heroId,
        opponentIds: users,
      }),
      ...store.packetFor({
        family,
        cash: mode === 'cash',
        heroId,
        opponentIds: users,
        street,
        atMs: T0 + hand * 9000,
        bigBlind: 1,
      }),
    }));
    const snapshot = {
      generation: hand,
      fence: `table:${hand}:${d}`,
      decisionKey: '',
      decisionTimeMs: T0 + hand * 9000,
      player: { seat: d % 9, user_id: heroId, stack: 100, cards: [{ rank: 'A', suit: 's' }] },
      gameState: {
        gameVariant: family,
        gameMode: mode,
        pot: d * 3.5,
        players: users.map((u, seat) => ({
          user_id: u,
          seat,
          stack: 100,
          cards: [],
          is_folded: false,
          bet: 0,
        })),
        actionHistory: [...history],
      },
      style: 'balanced',
      mods: {},
      ...packets,
    };
    snapshot.decisionKey = timed('key', () => buildHorseDecisionKey(snapshot));
    digest.update(snapshot.decisionKey);
    timed('size', () => horseRequestAllowanceMetrics(snapshot));
    const copy = timed('copy', () => detachPlain(snapshot));
    timed('post', () => channel.port1.postMessage(copy));
    if (hand >= WARM) decisions += 1;
  }
  // the hand is over: everyone's record changed
  for (const u of users)
    for (const f of [family]) {
      const e = store.cache.get(`${f}|${u}`);
      if (e) {
        e.profile.hands += 1;
        e.profile.wm += 9000;
        e.seq += 1;
      }
    }
  await new Promise((done) => setImmediate(done));
}
channel.port1.close();
let total = 0;
for (const [step, ms] of Object.entries(spent)) {
  total += ms;
  console.log(step.padEnd(8), (ms / decisions).toFixed(3), 'ms per decision');
}
console.log('total   ', (total / decisions).toFixed(3), 'ms per decision');
console.log('keys    ', digest.digest('hex'));
process.exit(0);
