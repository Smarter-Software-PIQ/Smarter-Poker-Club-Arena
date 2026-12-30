// Shared by the scheduled audit and isolated restore drill. Git is the independent
// reference. Never replace an absent archive or round an invalid amount to fit.
const HEADER = '# day\trow_count\tfirst_seq\tlast_seq\tnet_amount\tsha256\tnote';
const digest = /^[a-f0-9]{64}$/;

function integer(n) {
  if (
    !['number', 'string'].includes(typeof n) ||
    !/^\d+$/.test(n) ||
    !Number.isSafeInteger(Number(n))
  )
    throw Error('invalid ledger integer');
  return Number(n);
}

function fields(row) {
  const { day, row_count, first_seq, last_seq, net_amount, sha256 } = row;
  if (
    typeof day !== 'string' ||
    typeof sha256 !== 'string' ||
    !['number', 'string'].includes(typeof net_amount) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    new Date(day).toISOString().slice(0, 10) !== day ||
    !digest.test(sha256) ||
    !integer(row_count)
  )
    throw Error('invalid ledger day');
  const first = first_seq === null ? null : integer(first_seq);
  const last = last_seq === null ? null : integer(last_seq);
  if ((first === null) !== (last === null) || first > last) throw Error('invalid sequence bounds');
  const match = /^(-?\d+)(?:\.(\d{1,2})0*)?$/.exec(net_amount);
  if (!match || !Number.isSafeInteger(Number(match[1] + (match[2] || '').padEnd(2, '0'))))
    throw Error('invalid ledger amount');
  return [
    day,
    integer(row_count),
    first,
    last,
    match[1] + '.' + (match[2] || '').padEnd(2, '0'),
    sha256,
  ].join('\t');
}

export function compareDays(archive, days, restatements = []) {
  const lines = archive.split('\n');
  if (lines.shift() !== HEADER || lines.pop() !== '' || !lines.length)
    throw Error('missing or malformed ledger archive');
  const anchored = new Map();
  for (const line of lines) {
    const [day, row_count, first, last, net_amount, sha256] = line.split('\t');
    const record = fields({
      day,
      row_count,
      first_seq: first || null,
      last_seq: last || null,
      net_amount,
      sha256,
    });
    const prior = anchored.get(day);
    if (line !== record + '\t' + (prior ? 'restated' : 'original') || prior?.sha === sha256)
      throw Error('invalid anchor history');
    anchored.set(day, { record, sha: sha256, count: Number(row_count) });
  }
  if (!Array.isArray(days) || !days.length || !Array.isArray(restatements))
    throw Error('expected nonempty ledger coverage and a restatement list');

  const seen = new Set();
  const added = [];
  const unexplained = [];
  for (const row of days) {
    const record = fields(row);
    const day = row.day;
    if (seen.has(day)) throw Error('duplicate manifest day');
    seen.add(day);
    const prior = anchored.get(day);
    if (prior?.record === record) continue;
    if (prior) {
      // A previous destination alone is never evidence for this transition.
      // Require a continuous, ordered explanation from the latest Git line.
      let { sha, count } = prior;
      for (const r of restatements) {
        if (r.day !== day || r.old_sha256 !== sha || r.old_row_count !== count) continue;
        if (!digest.test(r.new_sha256) || !integer(r.new_row_count) || !r.reason?.trim()) break;
        sha = r.new_sha256;
        count = r.new_row_count;
      }
      if (prior.sha === row.sha256 || sha !== row.sha256 || count !== row.row_count) {
        unexplained.push(day + ': digest or metadata diverged');
        continue;
      }
    }
    added.push(record + '\t' + (prior ? 'restated' : 'original'));
  }
  for (const day of anchored.keys()) {
    if (!seen.has(day)) unexplained.push(day + ': anchored day missing');
  }
  return { added, unexplained };
}
