import { it } from 'vitest';
import { writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { functionNow } from './helpers/newestFunctionText';
const out = process.env.UNDO_OUT!;
const V = (process.env.UNDO_V ?? '').split(',');
it('gen', () => {
  for (const v of V) {
    const file = readdirSync('supabase/migrations').find((f) => f.startsWith(v))!;
    const sql = readFileSync('supabase/migrations/' + file, 'utf8');
    for (const m of sql.matchAll(/^-- @replaces-md5: (?:(\w+)\.)?(\w+)\(/gm)) {
      try {
        const t = functionNow(m[2], v).text.replace(/^CREATE (OR REPLACE )?FUNCTION/i, 'CREATE OR REPLACE FUNCTION') + ';\n';
        writeFileSync(`${out}/${v}-${m[2]}.sql`, t);
        console.log('GEN', v, m[2], t.length);
      } catch (e) { console.log('GEN-FAIL', v, m[2], (e as Error).message); }
    }
  }
}, 300000);
