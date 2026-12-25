/**
 * PARITY of the shown re-jam record with its measurement (rejam38, 2026-12-25; a lane tool, not run in CI).
 *
 *   cd server && npx tsx scripts/shown-jam-tiers/parity.mts <hands dir> <measured jams.jsonl> <out.txt>
 *
 * <hands dir>: the judge's hands export (scripts/ops/horse-hand-audit-holdem-lib.mjs buildHandsSql, files h-*.jsonl).
 * Each hand is turned into the HANDS PAGE's row shape (each node holds the actor's own seat row only) and read by
 * ShownJamRecord; the result is compared, jam by jam, with the measured record (role, depth, shown class).
 * Result of Dec 25 2026 on 340,341 hands of Dec 1-24: 119,084 of 119,084 jams, every role, depth band 99.959%,
 * record cell 99.953% of 91,523 shown jams.
 */
import { readdirSync, createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [P3raw, JAMS, OUT] = process.argv.slice(2);
if (!P3raw || !JAMS || !OUT) {
  console.error('usage: parity.mts <hands dir> <measured jams.jsonl> <out.txt>');
  process.exit(2);
}
const P3 = P3raw.endsWith('/') ? P3raw : P3raw + '/';
const R: any = await import('../../src/engine/opponentHud/ShownJamRecord.js');
const T: any = R;
const { NASH_PUSH_FOLD_V2 }: any = await import('../../src/engine/HorseNashPushFoldV2.data.js');
const E: any = await import('../../../scripts/ops/horse-hand-audit-holdem-eval.mjs');
const E2S = new Int16Array(169);
const N2S = new Map<string, number>(
  NASH_PUSH_FOLD_V2.classes.map((c: string, i: number) => [c, i])
);
for (let k = 0; k < 169; k++) E2S[k] = N2S.get(E.className(k))!;
const db = (x: number) => (x <= 10 ? 0 : x <= 15 ? 1 : 2);
const want = new Map<string, any>();
const byId = new Map<string, any[]>();
for (const l of readFileSync(JAMS, 'utf8').trim().split('\n')) {
  const j = JSON.parse(l);
  if (j.wc) {
    want.set(j.id + '|' + j.u, j);
    if (!byId.has(j.id)) byId.set(j.id, []);
    byId.get(j.id)!.push(j);
  }
}
export const toRow = (h: any) => {
  const by = new Map<number, string>(h.pl.map((p: any) => [Number(p[0]), p[1]]));
  return {
    id: h.id,
    game_variant: 'nlh',
    tournament_id: h.tid,
    big_blind: h.bb,
    bomb_pot: null,
    created_at: h.ts,
    players: h.pl.map((p: any) => ({ seat: p[0], userId: p[1], stack: p[3] })),
    actions: (h.acts || []).map((a: any) => {
      const seat = a[0] === null ? null : Number(a[0]);
      const snap = Array.isArray(a[8]) ? a[8].filter((x: any) => Number(x[0]) === seat) : null;
      return {
        seat,
        userId: by.get(seat as number) ?? null,
        stage: a[1],
        action: a[2],
        amount: a[3],
        ...(snap
          ? {
              publicNode: {
                pot: a[5],
                toCall: a[6],
                currentBet: a[7],
                seats: snap,
                ...(a[9] === 'true'
                  ? { allInOrFold: true }
                  : a[9] === 'false'
                    ? { allInOrFold: false }
                    : {}),
              },
            }
          : {}),
      };
    }),
    showdown: (h.sd || []).map((s: any) => ({
      seat: s[0],
      user_id: s[1],
      mucked: String(s[2]) === 'false' ? false : true,
    })),
    showdown_reveal: h.shown || null,
  };
};
let hands = 0,
  got = 0,
  both = 0,
  roleOk = 0,
  bandOk = 0,
  onlyMine = 0,
  onlyWant = 0,
  shownBoth = 0,
  cellOk = 0,
  shownOnlyMine = 0,
  shownOnlyWant = 0,
  taofMine = 0;
const seenIds = new Set<string>();
const miss: string[] = [];
const fixture: any[] = [];
for (const f of readdirSync(P3)
  .filter((x) => /^h-\d+\.jsonl$/.test(x))
  .sort()) {
  const rl = createInterface({ input: createReadStream(P3 + f) });
  for await (const line of rl) {
    if (!line) continue;
    let h: any;
    try {
      h = JSON.parse(line.includes('\\\\') ? line.replace(/\\\\/g, '\\') : line);
    } catch {
      continue;
    }
    if (seenIds.has(h.id)) continue;
    seenIds.add(h.id);
    hands++;
    const row = toRow(h);
    const jams = R.publicJamsOfHand(row) ?? [];
    const cells = R.shownJamCellsOfHand(row) ?? {};
    const mineU = new Set<string>();
    for (const j of jams) {
      mineU.add(j.userId);
      got++;
      const w = want.get(h.id + '|' + j.userId);
      if (!w) {
        onlyMine++;
        if (h.taof) taofMine++;
        if (miss.length < 12)
          miss.push(
            `onlyEngine ${h.id.slice(0, 8)} role ${j.role} depth ${j.depthBB.toFixed(2)} taof ${h.taof}`
          );
        continue;
      }
      both++;
      if ((w.role === 'rejam' ? 0 : 1) === j.role) roleOk++;
      if (db(w.eff) === j.band) bandOk++;
      else if (miss.length < 12)
        miss.push(`band ${h.id.slice(0, 8)} measured eff ${w.eff} engine ${j.depthBB.toFixed(2)}`);
      const c = cells[j.userId];
      if (w.scls >= 0 && c !== undefined) {
        shownBoth++;
        const tier = Number(T.SHOWN_JAM_TIERS[`${w.role}|${db(w.eff)}`].tiers[E2S[w.scls]]);
        if (R.shownJamIndex(w.role === 'rejam' ? 0 : 1, db(w.eff), tier) === c) cellOk++;
      } else if (w.scls >= 0) shownOnlyWant++;
      else if (c !== undefined) shownOnlyMine++;
    }
    for (const w of byId.get(h.id) ?? [])
      if (!mineU.has(w.u)) {
        onlyWant++;
        if (miss.length < 24)
          miss.push(`onlyMeasured ${h.id.slice(0, 8)} ${w.role} eff ${w.eff} shown ${w.scls >= 0}`);
      }
  }
}
const txt = [
  `PARITY on ${hands} hands, page-shaped rows (actor's own seat row only):`,
  `engine jams ${got}; measured jams ${want.size}; in both ${both}; engine only ${onlyMine} (of them in an All-In-Or-Fold tournament by the tournament flag: ${taofMine}); measured only ${onlyWant}`,
  `role agrees ${roleOk} of ${both}; depth band agrees ${bandOk} of ${both} (${((100 * bandOk) / both).toFixed(3)}%)`,
  `shown in both ${shownBoth}; record cell agrees ${cellOk} of ${shownBoth} (${((100 * cellOk) / Math.max(1, shownBoth)).toFixed(3)}%); shown only measured ${shownOnlyWant}; shown only engine ${shownOnlyMine}`,
  ...miss,
].join('\n');
console.log(txt);
writeFileSync(OUT, txt + '\n');
process.exit(0);
