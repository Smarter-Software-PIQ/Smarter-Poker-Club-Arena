// Read psql -XqAt output from the isolated recovery target. No network or writes.
import { readFileSync } from 'node:fs';
import { compareDays } from '../ci/ledger-day-comparison.mjs';

try {
  const through = process.argv[2];
  const days = readFileSync(0, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const archive = readFileSync('docs/attestation/chip-ledger-days.tsv', 'utf8');
  const { added, unexplained } = compareDays(archive, days);
  if (added.length || unexplained.length || days.at(-1).day !== through) {
    console.error('Recovery coverage mismatch', { unanchored: added.length, unexplained, through });
    process.exitCode = 1;
  } else {
    const legs = days.reduce((n, day) => n + Number(day.row_count), 0);
    console.log(`Ledger matches Git through ${through}: ${days.length} days, ${legs} legs`);
  }
} catch (error) {
  console.error('Recovery evidence unreadable:', error.message);
  process.exitCode = 2;
}
