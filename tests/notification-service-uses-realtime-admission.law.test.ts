import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('NotificationService uses authenticated realtime admission', () => {
  it('subscribes to public.notifications through subscribeRealtime rather than bare .subscribe()', () => {
    const src = read('src/services/NotificationService.ts');
    expect(src).toMatch(
      /import\s+\{\s*subscribeRealtime\s*\}\s+from\s+['"]\.\.\/lib\/subscribeRealtime['"]/
    );
    expect(src).toMatch(/subscribeRealtime\(\s*channel,/);
    expect(src).not.toMatch(/\.subscribe\(\(status:\s*string/);
  });

  it('aborts pending realtime admission on unsubscribe', () => {
    const src = read('src/services/NotificationService.ts');
    expect(src).toMatch(/this\.admissionController\.abort\(\)/);
  });
});
