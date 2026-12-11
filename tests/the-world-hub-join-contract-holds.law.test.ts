/**
 * LAW: THE WORLD HUB JOIN CONTRACT HOLDS (2026-12-11).
 *
 * On Dec 3 2026 World Hub #3612 made the new signup flow join Kings Club
 * through fn_join_club_atomic without the invite, so the database never tied
 * the join to the inviter and no inviter was told for a week. Each
 * repository's own tests passed. This law is the Club Arena half of a
 * two-sided contract:
 *
 *   tests/fixtures/world-hub-club-join-contract.json is byte-identical to
 *   World Hub __tests__/fixtures/club-arena-join-contract.json (both pin the
 *   same SHA-256 below). World Hub's
 *   __tests__/invite-signup-reaches-the-club-join.law.test.mjs runs every
 *   signup/join path against a recording client and proves each call uses
 *   these names and carries the invite.
 *
 * What this pins on this side:
 *   1. The newest migration definition of every contracted RPC keeps the
 *      exact argument names, order, types and defaults World Hub calls.
 *   2. A join with no invite argument still reads the recorded claim
 *      (club_invite_attributions) before it decides the upline, and every
 *      join tells the inviter through fn_club_invite_emit_joined.
 *
 * Changing a contracted signature means changing this fixture, its hash here
 * and the World Hub copy and hash in the same change set.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const DIR = resolve(ROOT, 'supabase/migrations');
const FIXTURE = 'tests/fixtures/world-hub-club-join-contract.json';
const CONTRACT_SHA256 = 'aa45f879ce3055eba44ddea5235cce8d41a5357daff856817e59b53e6c269ae2';

type Arg = { name: string; type: string; default?: boolean };
type Rpc = { args: Arg[]; carries_invite?: string; without_invite_reads_recorded_claim?: boolean };

const raw = readFileSync(resolve(ROOT, FIXTURE));
const contract = JSON.parse(raw.toString('utf8')) as { rpcs: Record<string, Rpc> };

/** name -> { params, body } of the newest CREATE [OR REPLACE] FUNCTION public.<name>. */
function newestDefinitions(names: string[]) {
  const out = new Map<string, { file: string; params: string; body: string }>();
  const files = readdirSync(DIR).filter((f) => /^\d{14}_.*\.sql$/.test(f)).sort();
  for (const file of files) {
    const sql = readFileSync(resolve(DIR, file), 'utf8');
    for (const name of names) {
      const re = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?"?${name}"?\\s*\\(`, 'gi');
      for (const m of sql.matchAll(re)) {
        let depth = 1;
        let i = m.index! + m[0].length;
        const start = i;
        while (depth > 0 && i < sql.length) {
          if (sql[i] === '(') depth++;
          else if (sql[i] === ')') depth--;
          i++;
        }
        const params = sql.slice(start, i - 1);
        const tag = /\bAS\s+(\$\w*\$)/i.exec(sql.slice(i));
        const bodyStart = i + tag!.index + tag![0].length;
        const body = sql.slice(bodyStart, sql.indexOf(tag![1], bodyStart));
        out.set(name, { file, params, body });
      }
    }
  }
  return out;
}

const TYPE_ALIASES: Record<string, string> = {
  timestamptz: 'timestamp with time zone',
  bool: 'boolean',
  int: 'integer',
  int4: 'integer',
  varchar: 'character varying',
};

function parseParams(params: string): Arg[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of params) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts.map((part) => {
    const text = part.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
    const [head, ...rest] = text.split(/\s+(?:DEFAULT|=)\s+/i);
    const words = head.replace(/^(IN|INOUT)\s+/i, '').split(' ');
    const name = words.shift()!.replace(/"/g, '');
    const type = words.join(' ').toLowerCase().replace(/^public\./, '');
    const arg: Arg = { name, type: TYPE_ALIASES[type] ?? type };
    if (rest.length) arg.default = true;
    return arg;
  });
}

const strip = (s: string) => s.replace(/--[^\n]*/g, ' ');

describe('the World Hub join contract holds', () => {
  const names = Object.keys(contract.rpcs);
  const defs = newestDefinitions(names);

  it('is the exact fixture World Hub pins', () => {
    expect(createHash('sha256').update(raw).digest('hex')).toBe(CONTRACT_SHA256);
    expect(names.sort()).toEqual([
      'fn_club_invite_claim',
      'fn_club_invite_pending',
      'fn_club_invite_resolve',
      'fn_join_club_atomic',
      'fn_settle_signup_referral',
    ]);
  });

  for (const name of Object.keys(contract.rpcs)) {
    it(`${name} keeps the argument names, order, types and defaults World Hub calls`, () => {
      const def = defs.get(name);
      expect(def, `${name} has no migration definition`).toBeTruthy();
      const actual = parseParams(def!.params).map((a) => ({ ...a, default: a.default ?? false }));
      const expected = contract.rpcs[name].args.map((a) => ({ ...a, default: a.default ?? false }));
      expect(actual, `${name} in ${def!.file}`).toEqual(expected);
      const carried = contract.rpcs[name].carries_invite;
      if (carried) expect(expected.map((a) => a.name)).toContain(carried);
    });
  }

  it('a join without the invite argument still reads the recorded claim and tells the inviter', () => {
    const body = strip(defs.get('fn_join_club_atomic')!.body);
    expect(contract.rpcs.fn_join_club_atomic.without_invite_reads_recorded_claim).toBe(true);
    const noCode = body.indexOf('IF v_ref IS NULL THEN');
    expect(noCode).toBeGreaterThan(-1);
    const branch = body.slice(noCode, body.indexOf('END IF;', body.indexOf('END IF;', noCode) + 1));
    expect(branch).toContain('public.club_invite_attributions');
    expect(branch).toContain('fn_redeem_club_invite_code(');
    expect(body).toContain('fn_redeem_club_invite_code(v_club.id,v_uid,v_ref)');
    expect(body).toContain('fn_club_invite_emit_joined(v_club.id,v_uid)');
  });

  it('a claim recorded after the join still tells the inviter', () => {
    const body = strip(defs.get('fn_club_invite_claim')!.body);
    expect(body).toContain('fn_club_invite_emit_joined(');
  });
});
