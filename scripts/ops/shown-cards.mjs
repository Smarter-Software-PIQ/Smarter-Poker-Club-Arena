// The one shown-cards condition (scripts/ops/shown-cards-condition.sql) for JavaScript readers.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONDITION = readFileSync(join(HERE, 'shown-cards-condition.sql'), 'utf8')
  .split('\n')
  .filter((l) => l.trim() && !l.startsWith('--'))
  .join(' ')
  .trim();
const NAME = /^[a-z_][a-z0-9_.:]*$/i;

/** SQL: did this player show his hand? hand: a hand_history alias; user: the player id expression (alias.column). */
export function shownCardsSql(hand, user) {
  if (!NAME.test(hand) || !NAME.test(user)) throw new Error('shownCardsSql takes plain SQL names');
  return CONDITION.replaceAll('__HAND__', hand).replaceAll('__USER__', user);
}
