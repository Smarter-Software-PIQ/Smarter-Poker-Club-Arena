// EVERY MEASURED TABLE SAYS WHEN IT WAS FITTED AND WHOSE PLAY IT MEASURES (PLO lead-24 worker stale24, 2026-12-20).
//
// A measured table (a .json or .data.ts file an option prices a decision on) is a picture of play in its fit window.
// When that play changes, the picture is stale and the option keeps pricing the old play: on Dec 20 the PLO6 river
// table's fit window (Nov 1 - Dec 13) straddled about 100 Omaha option changes (Nov 15 - Dec 1); the facing Horse won
// 0.151 of river wagers in the week of Nov 1 and 0.25-0.26 since Nov 29, bettors bluffed 0.044 then and 0.17-0.18 now,
// and about 95% of the bettors pooled in it are Horses (docs/horse-root-causes.d/measured-tables-go-stale.md). No table
// recorded its window in a form anything could check, so nothing could say a table was older than the play it measures.
//
// Every table is now declared with { options, whose, measures, fitWindow, horseShare, playChangedBy, drift? }:
//   existing tables in docs/horse-measured-tables.json (frozen list: a new table is never added there), a NEW table in
//   its option's declaration (server/src/engine/horseOptions/declared/<option>.json, field measuredTables).
// tests/a-measured-table-declares-its-fit-window.law.test.ts fails a data table with no valid record;
// scripts/ops/horse-option-switch.mjs (check 11c) warns, and needs --ack-stale-table, when an option goes on, on_shadow
// or shadow while a table it prices on was fitted before the newest recorded change to the play it measures;
// scripts/ops/horse-measured-table-drift.mjs re-reads a table's cells on recent hands. Pure: no file, no database.
export const MEASURED_TABLES_FILE = 'docs/horse-measured-tables.json';
export const MEASURED_TABLES_SCHEMA = 'horse-measured-tables/v1';
/** Whose play a table's cells count. people: people's own actions or hands; people-answering: people's answers to a
 *  wager by anyone (a Horse release changes the wagers they face); horses: the Horses' own play; pooled: people and
 *  Horses in the same cells; mixed: people's and Horses' play in separate parts of one file; field-total: what a whole
 *  field does in one event (add-ons taken), read only times a count of that field, never as one player's rate. */
/** Whose play ONE PART of a mixed table counts (pooled39, 2026-12-25): a part is never itself mixed. */
export const MEASURED_PART_WHOSE = Object.freeze([
  'people',
  'people-answering',
  'horses',
  'pooled',
]);
/**
 * Problems with the `parts` of a table record ([] when valid or absent). A `mixed` table holds people's and Horses'
 * play in separate parts of one file; `parts` says which part is whose. A part that holds both in the same cells is
 * `pooled`, and law F of aFittedShadeDeclaresWhatItPools then asks for the test that the two play alike. A table whose
 * parts are all kept apart names where its fit keeps them apart (keptApartBy: { file, pattern }), which that law reads.
 */
export function measuredPartsProblems(path, rec) {
  const at = `measured table ${path}`;
  if (!rec || rec.parts === undefined) {
    return rec && rec.keptApartBy !== undefined
      ? [`${at}: keptApartBy belongs to a table that declares its parts`]
      : [];
  }
  const p = [];
  if (rec.whose !== 'mixed')
    p.push(`${at}: only a mixed table declares parts (whose is ${rec.whose})`);
  if (!Array.isArray(rec.parts) || rec.parts.length < 2)
    return [...p, `${at}: parts lists at least two parts, each { what, whose }`];
  for (const x of rec.parts) {
    if (!x || typeof x !== 'object' || !isText(x.what))
      p.push(`${at}: a part says what it holds (at least ${MIN_TEXT} characters)`);
    if (!x || !MEASURED_PART_WHOSE.includes(x.whose))
      p.push(`${at}: a part's whose is one of ${MEASURED_PART_WHOSE.join(', ')}`);
  }
  const whose = rec.parts.map((x) => x?.whose);
  const pooled = whose.includes('pooled');
  if (
    !pooled &&
    !(whose.some((w) => w === 'people' || w === 'people-answering') && whose.includes('horses'))
  )
    p.push(`${at}: a mixed table with no pooled part has a people part and a Horse part`);
  const k = rec.keptApartBy;
  if (!pooled) {
    if (!k || typeof k !== 'object' || typeof k.file !== 'string' || !isText(k.pattern, 8))
      p.push(
        `${at}: a mixed table with no pooled part names where its fit keeps people and Horses apart (keptApartBy: { file, pattern })`
      );
    else {
      if (k.file.startsWith('/') || k.file.includes('..'))
        p.push(`${at}: keptApartBy.file is a repository path`);
      try {
        new RegExp(k.pattern);
      } catch {
        p.push(`${at}: keptApartBy.pattern is not a valid pattern`);
      }
    }
  } else if (k !== undefined)
    p.push(`${at}: a table with a pooled part is not kept apart (no keptApartBy)`);
  return p;
}
export const MEASURED_WHOSE = Object.freeze([
  'people',
  'people-answering',
  'horses',
  'pooled',
  'mixed',
  'field-total',
]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_TEXT = 24;

/** A path the engine can read a measured table from: a server-relative .json or .data.ts under src/engine, not a
 *  declaration, fixture, golden or census file. */
export function isDataTablePath(p) {
  const s = String(p ?? '');
  return (
    /^src\/engine\/[A-Za-z0-9_./-]+(?:\.json|\.data\.ts)$/.test(s) &&
    !/\/declared\/|\/fixtures\/|\.golden\.json$|\.census\.json$|\.pilot\.json$|\.indep\.json$/.test(
      s
    ) &&
    !s.includes('..')
  );
}

const isText = (v, min = MIN_TEXT) => typeof v === 'string' && v.trim().length >= min;

/** The event classes a field-total cell may be keyed by: nothing a player at the table does or holds. */
export const FIELD_TOTAL_CELL_KEY = /^(?:fb|paid)_(?:all|pko|flat|mystery|regular)$/;
/** The figures that count a field. A field-total rate is read only in a product with one of them. */
export const FIELD_COUNTS = Object.freeze(['entries', 'recoveries', 'seatedWithoutAddOn']);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
/**
 * Problems with the `fieldTotal` of a table record ([] when valid, or when the table is no field total) (pooled42,
 * 2026-12-25). A field-total table says what the whole field of an EVENT does; its reader multiplies the cell by a
 * count of that field. Whether people and Horses play alike is then a question about the TOTAL: how far the people in
 * the field move it. That is measured, never argued: per cell, over the same events, the share with everybody and the
 * share with people taken out. The difference may not exceed the cell's own standard error; past it the table is a
 * pooled one and needs the populations test.
 */
export function fieldTotalProblems(path, rec) {
  const at = `measured table ${path}`;
  const f = rec?.fieldTotal;
  if (rec?.whose !== 'field-total')
    return f === undefined
      ? []
      : [`${at}: fieldTotal belongs to a table whose play is field-total`];
  if (!f || typeof f !== 'object' || Array.isArray(f))
    return [`${at}: a field-total table declares fieldTotal: { counts, why, readBy, test }`];
  const p = [];
  if (!isText(f.counts)) p.push(`${at}: fieldTotal.counts says what is counted over what`);
  if (!isText(f.why, 80))
    p.push(
      `${at}: fieldTotal.why says why one player's rate is never read from it (80 characters)`
    );
  const r = f.readBy;
  if (!r || typeof r.file !== 'string' || !/^[A-Za-z]\w*$/.test(String(r.accessor)))
    p.push(
      `${at}: fieldTotal.readBy is { file, accessor }: the one function the cells are read through`
    );
  const t = f.test;
  if (!t || !isText(t.what) || !isText(t.recorded, 8) || !t.cells || typeof t.cells !== 'object')
    return [...p, `${at}: fieldTotal.test is { what, recorded, cells }`];
  for (const [key, c] of Object.entries(t.cells)) {
    const id = `${at} / ${key}`;
    if (!FIELD_TOTAL_CELL_KEY.test(key))
      p.push(
        `${id}: a field total is keyed by the event's class, never by a player, seat, stack, size or hand`
      );
    if (
      !c ||
      ![c.everybody, c.withoutPeople, c.cellSe, c.largestEvent].every(num) ||
      !(c.events >= 8)
    ) {
      p.push(
        `${id}: { events (8 or more), everybody, withoutPeople, cellSe, largestEvent, people }`
      );
      continue;
    }
    if (!c.people || !(c.people.n >= 0) || !(c.people.of > c.people.n))
      p.push(`${id}: people is { n, of }: people's rows of the cell and all of them`);
    if (!(c.cellSe > 0)) p.push(`${id}: cellSe is the standard error stored in the table`);
    if (Math.abs(c.everybody - c.withoutPeople) > c.cellSe)
      p.push(
        `${id}: people move the total by ${(c.everybody - c.withoutPeople).toFixed(4)}, more than its standard error ${c.cellSe}: it needs the populations test (whose: pooled)`
      );
  }
  if (Object.keys(t.cells).length === 0) p.push(`${at}: fieldTotal.test.cells is empty`);
  return p;
}

/** Problems with one table record ([] when it is valid). */
export function measuredTableProblems(path, rec) {
  const at = `measured table ${path}`;
  const p = [];
  if (!isDataTablePath(path))
    p.push(`${at}: not a server-relative src/engine .json or .data.ts table path`);
  if (!rec || typeof rec !== 'object' || Array.isArray(rec))
    return [...p, `${at}: the record is an object`];
  if (
    !Array.isArray(rec.options) ||
    !rec.options.every((o) => typeof o === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(o))
  )
    p.push(
      `${at}: options lists the options that price on it (plain option names; [] when none does yet)`
    );
  if (rec.notMeasured !== undefined) {
    if (!isText(rec.notMeasured))
      p.push(
        `${at}: notMeasured says why the file holds no measured play (at least ${MIN_TEXT} characters)`
      );
    for (const k of ['whose', 'fitWindow', 'playChangedBy'])
      if (rec[k] !== undefined) p.push(`${at}: a notMeasured table carries no ${k}`);
    return p;
  }
  if (!MEASURED_WHOSE.includes(rec.whose))
    p.push(`${at}: whose is one of ${MEASURED_WHOSE.join(', ')}`);
  if (!isText(rec.measures))
    p.push(
      `${at}: measures says what the cells count and whose behaviour (at least ${MIN_TEXT} characters)`
    );
  const w = rec.fitWindow;
  if (!w || typeof w !== 'object' || Array.isArray(w))
    p.push(`${at}: fitWindow is { from, to, recorded } or { unknown }`);
  else if (w.unknown !== undefined) {
    if (!isText(w.unknown))
      p.push(
        `${at}: fitWindow.unknown says why the window is not known (at least ${MIN_TEXT} characters)`
      );
    if (w.from !== undefined || w.to !== undefined)
      p.push(`${at}: fitWindow is either a window or unknown, not both`);
  } else {
    if (!DATE.test(String(w.from)) || !DATE.test(String(w.to)))
      p.push(
        `${at}: fitWindow.from and fitWindow.to are YYYY-MM-DD (the window's first and last day, UTC)`
      );
    else if (w.from > w.to) p.push(`${at}: fitWindow.from is after fitWindow.to`);
    if (!isText(w.recorded, 8))
      p.push(
        `${at}: fitWindow.recorded names where the window is recorded (the table header, its source field, its authority doc)`
      );
  }
  if (
    !(
      rec.horseShare === null ||
      (typeof rec.horseShare === 'number' && rec.horseShare >= 0 && rec.horseShare <= 1)
    )
  )
    p.push(
      `${at}: horseShare is the share of its rows that are Horse play (0..1) or null when not recorded`
    );
  if (!Array.isArray(rec.playChangedBy))
    p.push(
      `${at}: playChangedBy lists option-name patterns whose switch changes change the play it measures`
    );
  else {
    for (const r of rec.playChangedBy) {
      try {
        new RegExp(String(r));
      } catch {
        p.push(`${at}: playChangedBy ${String(r)} is not a valid pattern`);
      }
    }
    if (rec.whose && rec.whose !== 'people' && rec.playChangedBy.length === 0)
      p.push(
        `${at}: a table of ${rec.whose} play names the options that change that play (playChangedBy); only a people table may list none`
      );
  }
  p.push(...measuredPartsProblems(path, rec), ...fieldTotalProblems(path, rec));
  if (rec.drift !== undefined && typeof rec.drift !== 'string')
    p.push(
      `${at}: drift names the drift-read adapter (scripts/ops/horse-measured-table-drift-lib.mjs)`
    );
  return p;
}

/** The registry file: { schema, frozen: [paths], tables: { path: record } }; throws naming every problem. */
export function parseMeasuredTables(text) {
  const j = JSON.parse(String(text));
  const problems = [];
  if (j?.schema !== MEASURED_TABLES_SCHEMA)
    problems.push(`${MEASURED_TABLES_FILE}: schema is ${MEASURED_TABLES_SCHEMA}`);
  if (!j?.tables || typeof j.tables !== 'object')
    problems.push(`${MEASURED_TABLES_FILE}: tables maps table paths to records`);
  else
    for (const [path, rec] of Object.entries(j.tables))
      problems.push(...measuredTableProblems(path, rec));
  if (problems.length) throw new Error(problems.join('\n'));
  return j;
}

/** Tables declared in option declarations: [{ file, json }] -> { path: { ...record, declaredBy } }; throws on a
 *  malformed record or a table declared twice. */
export function declaredMeasuredTables(declarations) {
  const out = {};
  const problems = [];
  for (const { file, json } of declarations) {
    const m = json?.measuredTables;
    if (m === undefined) continue;
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      problems.push(`${file}: measuredTables maps table paths to records`);
      continue;
    }
    for (const [path, rec] of Object.entries(m)) {
      problems.push(...measuredTableProblems(path, rec).map((x) => `${file}: ${x}`));
      if (out[path])
        problems.push(`${file}: ${path} is already declared by ${out[path].declaredBy}`);
      else out[path] = { ...rec, declaredBy: file };
    }
  }
  if (problems.length) throw new Error(problems.join('\n'));
  return out;
}

/** Every table record, registry and declarations together (a path in both: the declaration's record). */
export function allMeasuredTables(registry, declared) {
  return { ...(registry?.tables ?? {}), ...(declared ?? {}) };
}

/** The tables an option prices on: [{ table, rec }] (notMeasured files are not priced-on measurements). */
export function measuredTablesOfOption(option, tables) {
  return Object.entries(tables)
    .filter(
      ([, rec]) =>
        rec.notMeasured === undefined && Array.isArray(rec.options) && rec.options.includes(option)
    )
    .map(([table, rec]) => ({ table, rec }))
    .sort((a, b) => (a.table < b.table ? -1 : 1));
}

/**
 * The newest recorded change to the play a table measures: the newest switch change (auditNewest: [{ option,
 * changed_at }]) of an option matching playChangedBy, or the merge day of a recorded source fix
 * (docs/horse-source-fixes.json) naming a matching option. { at: 'YYYY-MM-DD...' | null, by: string | null }.
 */
export function newestPlayChange(rec, { auditNewest = [], sourceFixes = [] } = {}) {
  const pats = (rec?.playChangedBy ?? []).map((r) => new RegExp(String(r)));
  const hit = (o) => pats.some((re) => re.test(String(o)));
  let at = null;
  let by = null;
  for (const r of auditNewest) {
    const t = r?.changed_at ? new Date(r.changed_at).toISOString() : null;
    if (t && hit(r.option) && (at === null || t > at)) {
      at = t;
      by = `switch change of ${r.option}`;
    }
  }
  for (const f of sourceFixes) {
    if (!(f?.options ?? []).some(hit)) continue;
    const t = `${f.merged}T00:00:00.000Z`;
    if (at === null || t > at) {
      at = t;
      by = `source fix ${f.id} (#${f.pr})`;
    }
  }
  return { at, by };
}

/**
 * The tables an option prices on that may no longer show the play they measure: the fit window is unknown, or it
 * ends before the day of the newest recorded change to that play. [{ table, fitTo, newestChange, by, reason }].
 */
export function staleTablesOfOption(option, { tables, auditNewest = [], sourceFixes = [] }) {
  const out = [];
  for (const { table, rec } of measuredTablesOfOption(option, tables)) {
    const fitTo = rec.fitWindow?.to ?? null;
    const { at, by } = newestPlayChange(rec, { auditNewest, sourceFixes });
    if (fitTo === null)
      out.push({
        table,
        fitTo: null,
        newestChange: at,
        by,
        reason: `${table}: its fit window is not recorded (${rec.fitWindow?.unknown ?? 'unknown'}), so nothing shows it measures the play as it is now`,
      });
    else if (at !== null && at.slice(0, 10) > fitTo)
      out.push({
        table,
        fitTo,
        newestChange: at,
        by,
        reason: `${table}: fitted on play to ${fitTo}, but the play it measures (${rec.whose}) changed after that (${by}, ${at.slice(0, 10)})`,
      });
  }
  return out;
}

/**
 * The data tables that have no valid record: every path in `paths` (the tables the engine imports and the reference
 * decision sources name) must be declared, in the frozen registry when it is one of the registry's frozen tables, else
 * in an option declaration's measuredTables. Returns [{ table, why }] ([] when every table is declared).
 */
export function undeclaredTables(paths, registry, declared) {
  const frozen = new Set(registry?.frozen ?? []);
  const out = [];
  for (const table of [...new Set(paths)].filter(isDataTablePath).sort()) {
    if (declared?.[table]) continue;
    if (frozen.has(table) && registry?.tables?.[table]) continue;
    out.push({
      table,
      why: frozen.has(table)
        ? `${table} is in the frozen list of ${MEASURED_TABLES_FILE} but has no record there`
        : `${table} is a measured table with no record: declare it in its option's declaration (measuredTables: options, whose, measures, fitWindow, horseShare, playChangedBy)`,
    });
  }
  return out;
}

/** The data-table paths a source text imports, resolved against its own server-relative path (src/...). */
export function importedDataTables(file, text) {
  const out = [];
  const dir = String(file).split('/').slice(0, -1);
  const re = /(?:from|import\()\s*['"](\.{1,2}\/[^'"]+?(?:\.json|\.data(?:\.js|\.ts)?))['"]/g;
  for (const m of String(text).matchAll(re)) {
    const parts = [...dir];
    for (const seg of m[1].split('/')) {
      if (seg === '.' || seg === '') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    let p = parts.join('/');
    if (p.endsWith('.data.js')) p = p.slice(0, -3) + '.ts';
    else if (p.endsWith('.data')) p += '.ts';
    if (isDataTablePath(p)) out.push(p);
  }
  return out;
}
