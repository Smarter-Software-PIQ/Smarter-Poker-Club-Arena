// The off-site ledger fingerprint's chain rules (scripts/ci/ledger-fingerprint.mjs).
// The database half (an edited, inserted or deleted ledger row in a past day)
// is proven against PostgreSQL by tests/sql/ledger-fingerprint-2026-12-11/run.sh;
// this pins the store half, which needs no database: any edited, inserted,
// deleted or reordered line of the off-site file breaks the chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chainOf, readStore, nextDay, chicagoDate, GENESIS_PREV, sha256 } from './ledger-fingerprint.mjs';

function store(days) {
  let prev = GENESIS_PREV;
  return days.map((day, i) => {
    const e = { v: 1, day, rows: 100 + i, net: `${i}.00`, day_sha256: sha256(day), prev };
    e.chain = chainOf(prev, e.day, e.rows, e.net, e.day_sha256);
    prev = e.chain;
    return JSON.stringify(e);
  });
}
const DAYS = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];

test('an untouched store chains from the genesis value', () => {
  const r = readStore(store(DAYS).join('\n') + '\n');
  assert.deepEqual(r.problems, []);
  assert.equal(r.entries.length, 4);
  assert.equal(r.head, JSON.parse(store(DAYS)[3]).chain);
});

test('editing what a line claims breaks its own chain value', () => {
  const lines = store(DAYS);
  const e = JSON.parse(lines[1]); e.day_sha256 = sha256('forged'); lines[1] = JSON.stringify(e);
  assert.match(readStore(lines.join('\n')).problems.join(';'), /2026-12-02\) chain .* does not match its own content/);
});

test('editing a line AND its chain value breaks the next line', () => {
  const lines = store(DAYS);
  const e = JSON.parse(lines[1]); e.net = '999999.00';
  e.chain = chainOf(e.prev, e.day, e.rows, e.net, e.day_sha256); lines[1] = JSON.stringify(e);
  assert.match(readStore(lines.join('\n')).problems.join(';'), /line 3 \(2026-12-03\) names prev/);
});

test('deleting, inserting or reordering a line is refused', () => {
  const del = store(DAYS); del.splice(2, 1);
  assert.ok(readStore(del.join('\n')).problems.length > 0);
  const ins = store(DAYS); ins.splice(2, 0, ins[1]);
  assert.ok(readStore(ins.join('\n')).problems.length > 0);
  const swap = store(DAYS); [swap[1], swap[2]] = [swap[2], swap[1]];
  assert.ok(readStore(swap.join('\n')).problems.length > 0);
  const tail = store(DAYS).slice(1);
  assert.ok(readStore(tail.join('\n')).problems.length > 0, 'dropping the first line is refused too');
});

test('a line that is not JSON is refused, never skipped', () => {
  const lines = store(DAYS); lines.splice(1, 0, 'not json');
  assert.match(readStore(lines.join('\n')).problems.join(';'), /line 2 is not JSON/);
});

test('days are Chicago days across both DST changes', () => {
  assert.equal(chicagoDate(new Date('2026-12-02T05:59:59Z')), '2026-12-01');
  assert.equal(chicagoDate(new Date('2026-12-02T06:00:00Z')), '2026-12-02');
  assert.equal(chicagoDate(new Date('2026-07-02T04:59:59Z')), '2026-07-01');
  assert.equal(chicagoDate(new Date('2026-07-02T05:00:00Z')), '2026-07-02');
  assert.equal(nextDay('2026-03-08'), '2026-03-09');
  assert.equal(nextDay('2026-12-31'), '2027-01-01');
});
