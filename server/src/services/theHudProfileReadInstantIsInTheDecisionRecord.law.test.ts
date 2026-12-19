/**
 * LAW: a Horse decision that carried an opponent HUD packet records when each opponent profile behind it was read,
 * and that instant is in the record only: never in the decision snapshot, the worker request or the decision key.
 *
 * #13605 (2026-12-17) took the wall-clock read instants out of the HUD packet, because the packet is a decision
 * input and part of the decision key, and gave them beside it (OpponentHudStore.profileReadInstants). Nothing wrote
 * them anywhere, so the age of the profile a decision read could not be told afterwards. They are now written into
 * that decision's record (ca_horse_decision_records.decisions[].hi), by seat, by the table engine after the action
 * was accepted.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HORSE_DECISION_HUD_READ_INSTANTS_MAX,
  horseDecisionRecordEntry,
  noteHorseDecisionRecord,
  type PendingHorseDecisionRecord,
} from '../engine/HorseDecisionRecord.js';
import {
  opponentHudReadInstantsBySeat,
  setOpponentHudStoreForTest,
  type OpponentHudStore,
} from './OpponentHudStore.js';

const SRC = resolve(__dirname, '..');
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');
const T0 = 1_797_600_000_000;

const node = (hudReadInstants?: unknown) => ({
  seat: 2,
  actionOrdinal: 7,
  executed: 'call',
  decided: 'call',
  ...(hudReadInstants === undefined ? {} : { hudReadInstants }),
});

afterEach(() => setOpponentHudStoreForTest(null));

describe('the read instant of each opponent HUD profile is written into the decision record', () => {
  it('the record keeps [seat, epoch ms] pairs under `hi`, and nothing else changes', () => {
    const without = horseDecisionRecordEntry({ r: 'reference' }, node());
    const withHi = horseDecisionRecordEntry(
      { r: 'reference' },
      node([
        [1, T0],
        [4, T0 + 5],
      ])
    );
    expect(without).toEqual({ o: 7, s: 2, a: 'call', r: 'reference' });
    expect(withHi).toEqual({
      ...without,
      hi: [
        [1, T0],
        [4, T0 + 5],
      ],
    });
  });

  it('holds seats and instants only: a person id, a duplicate seat, a bad seat or a bad instant is not kept', () => {
    const entry = (v: unknown) => horseDecisionRecordEntry({ r: 'reference' }, node(v));
    // keyed by a person id (the shape profileReadInstants itself returns): refused whole
    expect(entry({ '3a7324f0-0000-4000-8000-000000000001': T0 })).not.toHaveProperty('hi');
    expect(entry([['3a7324f0-0000-4000-8000-000000000001', T0]])).not.toHaveProperty('hi');
    expect(
      entry([
        [1, T0],
        [1, T0 + 1],
        [99, T0],
        [-1, T0],
        [2.5, T0],
        [3, 0],
        [4, Number.NaN],
        [5, T0, 'extra'],
        [6, T0 + 6],
      ])?.hi
    ).toEqual([
      [1, T0],
      [6, T0 + 6],
    ]);
    const many = Array.from({ length: 40 }, (_, i) => [i % 16, T0 + i]);
    expect(entry(many)?.hi?.length).toBeLessThanOrEqual(HORSE_DECISION_HUD_READ_INSTANTS_MAX);
    expect(entry([])).not.toHaveProperty('hi');
    expect(entry('x')).not.toHaveProperty('hi');
  });

  it('reaches the hand list through noteHorseDecisionRecord', () => {
    const list: PendingHorseDecisionRecord[] = [];
    noteHorseDecisionRecord(list, 'horse-1', { r: 'reference' }, node([[3, T0]]));
    expect(list[0]?.entry.hi).toEqual([[3, T0]]);
  });

  it('is read from the store by seat, for live opponents only, and only when a packet was attached', () => {
    const asked: Array<{ family: unknown; ids: readonly string[] }> = [];
    setOpponentHudStoreForTest({
      profileReadInstants: (family: string, ids: readonly string[]) => {
        asked.push({ family, ids });
        return { 'person-a': T0 + 9, 'horse-b': T0 + 1 }; // person-c has no ready profile
      },
    } as unknown as OpponentHudStore);
    const gs = {
      gameVariant: 'plo4',
      players: [
        { seat: 5, user_id: 'person-a' },
        { seat: 1, user_id: 'horse-b' },
        { seat: 3, user_id: 'person-c' },
        { seat: 2, user_id: 'hero' },
        { seat: 4, user_id: 'folded-d', is_folded: true },
      ],
    };
    expect(opponentHudReadInstantsBySeat(gs, 'hero', true)).toEqual([
      [1, T0 + 1],
      [5, T0 + 9],
    ]);
    expect(asked).toEqual([{ family: 'plo4', ids: ['person-a', 'horse-b', 'person-c'] }]);
    // no packet on the snapshot: nothing is read and nothing is recorded
    expect(opponentHudReadInstantsBySeat(gs, 'hero', false)).toBeUndefined();
    expect(asked).toHaveLength(1);
    // a game with no HUD family, a store that throws, no store at all: undefined, never a throw
    expect(
      opponentHudReadInstantsBySeat({ ...gs, gameVariant: 'chess' }, 'hero', true)
    ).toBeUndefined();
    setOpponentHudStoreForTest({
      profileReadInstants: () => {
        throw new Error('boom');
      },
    } as unknown as OpponentHudStore);
    expect(opponentHudReadInstantsBySeat(gs, 'hero', true)).toBeUndefined();
    setOpponentHudStoreForTest(null);
    expect(opponentHudReadInstantsBySeat(gs, 'hero', true)).toBeUndefined();
  });
});

describe('the read instant is in the record only: no decision input and no decision key holds it', () => {
  const NAMES = /hudReadInstants|HudReadInstants/;
  /** The only production files that may name it: the store that reads it, the record, and the two hosts that
   *  carry it from beside the snapshot to the record. */
  const ALLOWED = new Set([
    'services/OpponentHudStore.ts',
    'engine/HorseDecisionRecord.ts',
    'engine/ServerTableEngineTurns.ts',
    'lightning/LightningHorse.ts',
    'lightning/LightningHandHost.ts',
  ]);

  it('no other production source names it (the worker, the decision logic and the key builder never see it)', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== 'node_modules') walk(full);
          continue;
        }
        if (!/\.(ts|mts|cts|js|mjs)$/.test(name) || /\.test\.|\.test-support\./.test(name))
          continue;
        const rel = full.slice(SRC.length + 1);
        if (!ALLOWED.has(rel) && NAMES.test(readFileSync(full, 'utf8'))) offenders.push(rel);
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  }, 120_000);

  it('the table engine reads it after the decision key is built and keeps it outside the snapshot', () => {
    const turns = read('engine/ServerTableEngineTurns.ts');
    const key = turns.indexOf(
      'decisionSnapshot.decisionKey = buildHorseDecisionKey(decisionSnapshot);'
    );
    const readAt = turns.indexOf('pendingHudReadInstants = opponentHudReadInstantsBySeat(');
    expect(key).toBeGreaterThan(0);
    expect(readAt).toBeGreaterThan(key);
    // it is assigned once, to a local of the turn, and used once, in the record's node
    expect(turns.match(/pendingHudReadInstants/g)).toHaveLength(3);
    expect(turns).toContain('hudReadInstants: pendingHudReadInstants,');
    expect(turns).not.toMatch(
      /decisionSnapshot\.[A-Za-z]*[hH]udReadInstants|\.\.\.opponentHudReadInstantsBySeat/
    );
  });

  it('Lightning reads it beside the finished snapshot and carries it on the decision, never on the snapshot', () => {
    const horse = read('lightning/LightningHorse.ts');
    const build = horse.slice(
      horse.indexOf('export function buildLightningHorseSnapshot('),
      horse.indexOf('export async function decideLightningHorse(')
    );
    expect(build).toContain('snapshot.decisionKey = buildHorseDecisionKey(snapshot);');
    expect(build).not.toMatch(NAMES);
    const decide = horse.slice(horse.indexOf('export async function decideLightningHorse('));
    expect(decide.indexOf('opponentHudReadInstantsBySeat(')).toBeGreaterThan(
      decide.indexOf('const snapshot = buildLightningHorseSnapshot(turn);')
    );
    expect(decide.indexOf('opponentHudReadInstantsBySeat(')).toBeLessThan(
      decide.indexOf('await lane().decideFast(snapshot, signal')
    );
    expect(horse).not.toMatch(/\.\.\.opponentHudReadInstantsBySeat/);
    expect(read('lightning/LightningHandHost.ts').match(/decision\.hudReadInstants/g)).toHaveLength(
      2
    );
  });

  it('the store gives seats, never ids, and stays beside the packet', () => {
    const store = read('services/OpponentHudStore.ts');
    const fn = store.slice(
      store.indexOf('export function opponentHudReadInstantsBySeat('),
      store.indexOf('export function opponentHudSnapshotField(')
    );
    expect(fn).toContain('out.push([p.seat as number, at]);');
    expect(fn).not.toMatch(/opponentHud\s*:/);
  });
});
