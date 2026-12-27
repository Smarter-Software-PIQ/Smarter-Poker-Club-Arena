import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import {
  ClubWalletShell,
  CLUB_WALLET_ARTWORK,
} from '../../src/components/wallet/ClubWalletArtwork';

test('wallet rows resolve distinct shipped artwork without replacing the responsive jackpot plate', () => {
  const sources = new Set<string>();
  for (const kind of Object.keys(CLUB_WALLET_ARTWORK) as Array<keyof typeof CLUB_WALLET_ARTWORK>) {
    const html = renderToStaticMarkup(<ClubWalletShell kind={kind} />);
    if (kind.endsWith('backup_bbj')) {
      expect(html).toContain('<picture');
      for (const size of ['desktop', 'mobile'])
        expect(html).toContain('/' + size + '/wallet-backup-bbj-wallet-v1.webp');
      continue;
    }
    const path = html.match(/<img [^>]*src="([^"]+)"/)?.[1];
    expect(path, kind).toBeTruthy();
    const relative = path!.slice(import.meta.env.BASE_URL.length);
    expect(existsSync(relative.startsWith('src/') ? relative : 'public/' + relative), kind).toBe(
      true
    );
    expect(sources.has(path!), kind).toBe(false);
    sources.add(path!);
  }
});
