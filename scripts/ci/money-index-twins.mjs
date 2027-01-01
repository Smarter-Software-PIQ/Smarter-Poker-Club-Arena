/**
 * AN INDEX THAT ONLY REPEATS THE START OF ANOTHER ONE IS NOT ADDED TO A MONEY TABLE (2026-12-31).
 *
 * On 2026-12-31 five of the money tables carried an index whose columns were just the first columns of a longer index over
 * the same rows. Each was correct when it was written; the longer one came later (or the shorter one was added without
 * looking), nothing compared them, and every add-on, buy-in and seat then wrote both. This compares them before merge.
 *
 * The starting point is what production really had (scripts/ci/fixtures/money-table-indexes.json, read from pg_index), and
 * migrations from REPLAY_FROM on are replayed over it in version order. A short index is a twin of a longer one when all of
 * these hold: same table, both btree, the same first columns with the same operator class, collation and direction (or all
 * reversed), the same WHERE, nothing carried in INCLUDE that the longer one lacks, and it enforces nothing.
 *
 * It refuses in both directions: a new short index beside a longer one, and a new longer index that leaves a shorter one
 * behind (drop the shorter one in the same file). WHERE clauses are compared as text without brackets or
 * casts, so one worded differently passes unseen. If both are really wanted, say why on a header line:  -- @index-twin-ok: <index name> <reason of 20+ characters>
 */
export const REPLAY_FROM = '20261224000000';

/** Blank comments; keep strings, because predicates are made of them. */
export function withoutComments(sql) {
  return sql.replace(/('(?:[^']|'')*')|--[^\n]*|\/\*[\s\S]*?\*\//g, (_, s) => s ?? ' ');
}

/** The text inside the bracket that opens at `at`, and where it closes. */
function bracket(text, at) {
  let depth = 0;
  let quoted = false;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === "'") quoted = !quoted;
    if (quoted) continue;
    if (text[i] === '(') depth += 1;
    if (text[i] === ')' && (depth -= 1) === 0) return { body: text.slice(at + 1, i), end: i + 1 };
  }
  return null;
}

function list(body) {
  const out = [''];
  let depth = 0;
  let quoted = false;
  for (const c of body) {
    if (c === "'") quoted = !quoted;
    if (!quoted && c === '(') depth += 1;
    if (!quoted && c === ')') depth -= 1;
    if (!quoted && depth === 0 && c === ',') out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

/** One spelling for what people write and what pg_get_indexdef prints. */
export function plain(expression) {
  return expression
    .split(/('(?:[^']|'')*')/)
    .map((part, i) => (i % 2 ? part : part.toLowerCase()))
    .join('')
    .replace(/::\s*[a-z_]+(?:\s+(?:with|without)\s+time\s+zone|\s+varying)?(?:\[\])?/g, '')
    .replace(/<>\s*all\s*\(\s*array\s*\[([^\]]*)\]\s*\)/g, 'not in ($1)')
    .replace(/=\s*any\s*\(\s*array\s*\[([^\]]*)\]\s*\)/g, 'in ($1)')
    .replace(/[()"]/g, ' ')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

function key(text) {
  let t = plain(text);
  const nulls = /\snulls\s+(first|last)$/.exec(t);
  if (nulls) t = t.slice(0, nulls.index);
  const desc = /\s(asc|desc)$/.exec(t);
  if (desc) t = t.slice(0, desc.index);
  const down = desc?.[1] === 'desc';
  const nullsFirst = nulls ? nulls[1] === 'first' : down;
  return { column: t, down, nullsFirst };
}

const NAME = String.raw`(?:"[^"]+"|[a-z_][\w$]*)`;
const CREATE = new RegExp(
  String.raw`\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${NAME})\s+ON\s+(?:ONLY\s+)?(?:public\s*\.\s*)?(${NAME})\s*(?:USING\s+(\w+)\s*)?(?=\()`,
  'gi'
);
const DROP = new RegExp(
  String.raw`\bDROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?((?:(?:public\s*\.\s*)?${NAME}\s*,?\s*)+?)(?=;|\bCASCADE\b|\bRESTRICT\b|$)`,
  'gi'
);
const RENAME = new RegExp(
  String.raw`\bALTER\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?:public\s*\.\s*)?(${NAME})\s+RENAME\s+TO\s+(${NAME})`,
  'gi'
);
const bare = (name) => name.replace(/"/g, '').trim();

/** What a file does to indexes, in the order it does it. */
export function indexSteps(sql) {
  const code = withoutComments(sql);
  const steps = [];
  for (const m of code.matchAll(CREATE)) {
    const keys = bracket(code, m.index + m[0].length);
    if (!keys) continue;
    let rest = code.slice(keys.end);
    let include = [];
    const inc = /^\s*INCLUDE\s*(?=\()/i.exec(rest);
    if (inc) {
      const b = bracket(rest, inc[0].length);
      if (!b) continue;
      include = list(b.body).map(plain);
      rest = rest.slice(b.end);
    }
    const semi = rest.search(/;(?=(?:[^']*'[^']*')*[^']*$)/);
    const tail = semi < 0 ? rest : rest.slice(0, semi);
    const where = /\bWHERE\b([\s\S]*)$/i.exec(tail);
    steps.push({
      at: m.index,
      create: {
        name: bare(m[2]),
        table: bare(m[3]),
        enforces: Boolean(m[1]),
        method: (m[4] ?? 'btree').toLowerCase(),
        keys: list(keys.body).map(key),
        include,
        where: where ? plain(where[1]) : '',
      },
    });
  }
  for (const m of code.matchAll(DROP)) {
    for (const n of m[1].split(',')) {
      const name = bare(n.replace(/^\s*public\s*\.\s*/i, ''));
      if (name) steps.push({ at: m.index, drop: name });
    }
  }
  for (const m of code.matchAll(RENAME))
    steps.push({ at: m.index, rename: [bare(m[1]), bare(m[2])] });
  return steps.sort((a, b) => a.at - b.at);
}

/** True when everything `short` can answer, `long` answers too. */
export function repeatsTheStartOf(short, long) {
  if (short.name === long.name || short.table !== long.table || short.enforces) return false;
  if (short.method !== 'btree' || long.method !== 'btree') return false;
  if (short.keys.length > long.keys.length || short.where !== long.where) return false;
  const lead = long.keys.slice(0, short.keys.length);
  if (!short.keys.every((k, i) => k.column === lead[i].column)) return false;
  const same = short.keys.every(
    (k, i) => k.down === lead[i].down && k.nullsFirst === lead[i].nullsFirst
  );
  const reversed = short.keys.every(
    (k, i) => k.down !== lead[i].down && k.nullsFirst !== lead[i].nullsFirst
  );
  if (!same && !reversed) return false;
  const carried = new Set([...long.keys.map((k) => k.column), ...long.include]);
  return short.include.every((c) => carried.has(c));
}

/** The production snapshot as a Map of name to index. */
export function fromSnapshot(snapshot) {
  const out = new Map();
  for (const { def, enforces } of snapshot.indexes) {
    const [{ create }] = indexSteps(`${def};`);
    out.set(create.name, { ...create, enforces: create.enforces || Boolean(enforces) });
  }
  return out;
}

/** Replays `files` ([{ name, sql }]) over the snapshot; returns the refusals. */
export function twinsAdded(snapshot, files) {
  const tables = new Set(snapshot.tables);
  const live = fromSnapshot(snapshot);
  const problems = [];
  for (const { name: file, sql } of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const added = new Set();
    for (const step of indexSteps(sql)) {
      if (step.drop) live.delete(step.drop);
      if (step.rename && live.has(step.rename[0])) {
        const [from, to] = step.rename;
        live.set(to, { ...live.get(from), name: to });
        live.delete(from);
        if (added.delete(from)) added.add(to);
      }
      if (step.create && tables.has(step.create.table) && !live.has(step.create.name)) {
        live.set(step.create.name, step.create);
        added.add(step.create.name);
      }
    }
    const allowed = new Set(
      [...sql.matchAll(/^-- @index-twin-ok: (\S+) (.{20,})$/gm)].map((m) => m[1])
    );
    const seen = new Set();
    for (const a of added) {
      if (!live.has(a)) continue; // the same file dropped it again
      for (const other of live.values()) {
        for (const [short, long] of [
          [live.get(a), other],
          [other, live.get(a)],
        ]) {
          if (!repeatsTheStartOf(short, long) || allowed.has(short.name)) continue;
          const pair = [short.name, long.name].sort().join(' ');
          if (seen.has(pair)) continue;
          seen.add(pair);
          problems.push(
            `${file}: ${short.name} on ${short.table} only repeats the start of ${long.name}; every write would pay for both. ` +
              (added.has(short.name)
                ? `Use ${long.name} instead of adding it.`
                : `Drop ${short.name} in the same file.`)
          );
        }
      }
    }
  }
  return problems;
}
