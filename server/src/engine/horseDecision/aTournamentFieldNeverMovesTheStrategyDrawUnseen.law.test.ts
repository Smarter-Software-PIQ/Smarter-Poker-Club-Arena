/**
 * LAW (sat29, PLO lead-27, 2026-12-26): a field of the tournament projection never moves the strategy draw unseen.
 *
 * Root cause: docs/horse-root-causes.d/a-satellite-hand-had-no-stage-until-entry-closed.md (third section). The key a
 * Horse's mixed strategy is sampled from holds every field of `gameState.tournament` that is not left out by name.
 * A data-only field added to the projection (the count of open rebuy offers) would have changed the draw of every
 * decision of every tournament with an offer open. One line in protocol.ts prevents it for that field, by name; the
 * NEXT field had nothing. The flag-off check cannot see it: its states do not carry a field that does not exist yet.
 *
 *  A  every key the table engine writes into the projection (read from the source of
 *     ServerTableEngineTurns.horseTournamentContext) is in exactly one list of protocol.ts: left out of
 *     the draw, in it since the baseline, or added to it on purpose with a reason. A key in no list fails; so does a
 *     listed name the engine no longer writes, and a spread the reader cannot read.
 *  B  the lists say what the key does: a field of the excluded list never changes the sampling key and always
 *     changes the full request key; a field of the other lists changes the sampling key.
 *  C  the reader itself: a scratch field added to the projection without a list entry is found, in a plain entry
 *     and in a conditional spread.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS,
  HORSE_DRAW_KEY_BASELINE_TOURNAMENT_FIELDS,
  HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS,
} from './protocol.js';
import { buildHorseDecisionKey, validatedHorsePolicySamplingKey } from './protocol.js';

const TURNS = join(dirname(fileURLToPath(import.meta.url)), '..', 'ServerTableEngineTurns.ts');
/** The first two lines of the projection literal: `tournament: {` and its constant first key. */
const PROJECTION_HEAD = /\n\s*tournament: \{\n\s*schemaVersion: 1,/;

/** Split the inside of a literal at its top-level commas. */
function entries(body: string): string[] {
  let depth = 0;
  let current = '';
  const parts: string[] = [];
  for (const c of body) {
    if ('{[('.includes(c)) depth++;
    if ('}])'.includes(c)) depth--;
    if (c === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += c;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.filter(Boolean);
}

/**
 * Pure. The keys the projection literal of `source` writes, and what could not be read. A plain entry gives its key;
 * a spread must be `...(<condition> ? { <entries> } : {})` and gives the keys of its object. Comment lines are dropped
 * first (a comma inside a comment is not an entry).
 */
export function tournamentProjectionKeys(source: string): { keys: string[]; unread: string[] } {
  // lines end where the language ends them, so a `//` comment cannot hide an entry behind a lone CR or U+2028/2029
  const text = source
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
  const head = PROJECTION_HEAD.exec(text);
  if (!head || PROJECTION_HEAD.exec(text.slice(head.index + 1)))
    return { keys: [], unread: ['the projection literal was not found exactly once'] };
  const open = text.indexOf('{', head.index);
  let depth = 0;
  let close = -1;
  for (let i = open; i < text.length; i++) {
    if ('{[('.includes(text[i])) depth++;
    else if ('}])'.includes(text[i]) && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) return { keys: [], unread: ['the projection literal does not close'] };
  const keys: string[] = [];
  const unread: string[] = [];
  const keyOf = (entry: string) => /^([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(entry)?.[1];
  for (const entry of entries(text.slice(open + 1, close))) {
    const inner = entry.startsWith('...')
      ? /^\.\.\.\([\s\S]+?\?\s*\{([\s\S]*)\}\s*:\s*\{\}\)$/.exec(entry)
      : null;
    if (entry.startsWith('...') && !inner) {
      unread.push(entry.replace(/\s+/g, ' '));
      continue;
    }
    for (const part of inner ? entries(inner[1]) : [entry]) {
      const key = keyOf(part);
      if (key) keys.push(key);
      else unread.push(part.replace(/\s+/g, ' '));
    }
  }
  return { keys, unread };
}

const EXCLUDED: readonly string[] = HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS;
const BASELINE: readonly string[] = HORSE_DRAW_KEY_BASELINE_TOURNAMENT_FIELDS;
const ADDED = Object.keys(HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS);

/** Pure. What is wrong between the keys the engine writes and the three lists; [] when every key is in exactly one. */
export function drawKeyListProblems(
  written: readonly string[],
  lists: { excluded: readonly string[]; baseline: readonly string[]; added: readonly string[] }
): string[] {
  const all = [...lists.excluded, ...lists.baseline, ...lists.added];
  const problems: string[] = [];
  for (const k of new Set(written))
    if (!all.includes(k))
      problems.push(
        `${k} is written into the tournament projection and is in no draw-key list: a data-only field goes in HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS; a field the draw must see goes in HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS with its reason`
      );
  for (const k of new Set(all)) {
    if (all.filter((x) => x === k).length > 1) problems.push(`${k} is listed more than once`);
    if (!written.includes(k)) problems.push(`${k} is listed and the projection does not write it`);
  }
  return problems;
}

describe('LAW: a field of the tournament projection never moves the strategy draw unseen', () => {
  const source = readFileSync(TURNS, 'utf8');

  it('A: every key the table engine writes into the projection is in exactly one draw-key list', () => {
    const { keys, unread } = tournamentProjectionKeys(source);
    expect(unread).toEqual([]);
    expect(keys.length).toBeGreaterThan(80);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('pendingRecoveryPlayers');
    expect(
      drawKeyListProblems(keys, { excluded: EXCLUDED, baseline: BASELINE, added: ADDED })
    ).toEqual([]);
    for (const [name, reason] of Object.entries(HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS))
      expect(reason.length, name).toBeGreaterThan(40);
  });

  it('B: the lists say what the key does', () => {
    const request = (tournament: Record<string, unknown>) => {
      const r = {
        fence: 'turn',
        decisionTimeMs: 1234,
        player: {},
        gameState: { tournament: { tournamentId: 'event-1', ...tournament } },
      } as never;
      const decisionKey = buildHorseDecisionKey(r);
      return {
        full: decisionKey,
        draw: validatedHorsePolicySamplingKey({ ...(r as object), decisionKey } as never),
      };
    };
    const plain = request({});
    for (const field of EXCLUDED) {
      const carried = request({ [field]: 7 });
      expect(carried.draw, `${field} is listed as left out of the draw`).toBe(plain.draw);
      expect(carried.full, `${field} must be bound by the full request key`).not.toBe(plain.full);
    }
    for (const field of [...BASELINE, ...ADDED]) {
      if (field === 'tournamentId') continue; // the plain request already carries it
      expect(request({ [field]: 7 }).draw, `${field} is listed as in the draw`).not.toBe(
        plain.draw
      );
    }
    expect(request({ tournamentId: 'event-2' }).draw).not.toBe(plain.draw);
    // what is INSIDE a field follows the field: a nested key of a field in the draw moves the draw (so the shapes of
    // protocol.ts are held on the real engine's projections), one inside an excluded field does not
    const m = { schemaVersion: 1, realM: 9 };
    expect(request({ m: { ...m, added: 1 } }).draw).not.toBe(request({ m }).draw);
    expect(request({ stackByUser: { u1: 10, added: 1 } }).draw).not.toBe(
      request({ stackByUser: { u1: 10 } }).draw
    );
    expect(request({ finalizedPrizeLadder: { a: 1, added: 1 } }).draw).toBe(
      request({ finalizedPrizeLadder: { a: 1 } }).draw
    );
  });

  it('C: a field added to the projection without a list entry is found (plain entry and conditional spread)', () => {
    const lists = { excluded: EXCLUDED, baseline: BASELINE, added: ADDED };
    const anchor = '        satelliteSeats: tctx?.satelliteSeats ?? 0,\n';
    expect(source.split(anchor)).toHaveLength(2);
    const plainEntry = source.replace(
      anchor,
      `${anchor}        scratchCount: tctx?.entrants ?? 0,\n`
    );
    const spread = source.replace(
      anchor,
      `${anchor}        ...(tctx?.entrants\n          ? { scratchCount: tctx.entrants, otherScratch: 1 }\n          : {}),\n`
    );
    const found = (text: string) =>
      drawKeyListProblems(tournamentProjectionKeys(text).keys, lists).map((p) => p.split(' ')[0]);
    expect(found(plainEntry)).toEqual(['scratchCount']);
    expect(found(spread)).toEqual(['scratchCount', 'otherScratch']);
    // a spread of a whole object cannot be read, and that is a failure, not a pass
    expect(
      tournamentProjectionKeys(source.replace(anchor, `${anchor}        ...extraFields,\n`)).unread
    ).toEqual(['...extraFields']);
    // a listed name the engine stopped writing, and a name in two lists
    expect(drawKeyListProblems(['a'], { excluded: ['a', 'b'], baseline: [], added: [] })).toEqual([
      'b is listed and the projection does not write it',
    ]);
    expect(drawKeyListProblems(['a'], { excluded: ['a'], baseline: ['a'], added: [] })).toEqual([
      'a is listed more than once',
    ]);
    // the reader on a small literal
    expect(
      tournamentProjectionKeys(
        '\n  tournament: {\n    schemaVersion: 1,\n    // a, comment\n    a: f(1, 2),\n    b,\n    ...(c ? { d: [1, 2], e } : {}),\n  },\n'
      )
    ).toEqual({ keys: ['schemaVersion', 'a', 'b', 'd', 'e'], unread: [] });
  });
});
