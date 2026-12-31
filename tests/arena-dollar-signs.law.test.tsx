import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { execFileSync } from 'node:child_process';
import { arenaDisplayText } from '../src/lib/arenaDisplay/text';
import { vipUsd } from '../src/lib/arenaDisplay/vipUsd';
import { formatGameTitle } from '../src/utils/formatGameTitle';
import { formatPopupText } from '../src/utils/popupStyle';
import { titleCase } from '../src/utils/titleCase';
import { createElement } from '../src/lib/arenaDisplay';
import { jsx } from '../src/lib/arenaDisplay/jsx-runtime';
import { jsxDEV } from '../src/lib/arenaDisplay/jsx-dev-runtime';

describe('dollar signs never reach arena display copy', () => {
  it('cleans both reported satellite names without changing amounts', () => {
    expect(formatGameTitle('Sunday Deep Stack Satellite $2')).toBe('Sunday Deep Stack Satellite 2');
    expect(formatGameTitle('Sunday Deep Stack Satellite $5')).toBe('Sunday Deep Stack Satellite 5');
    expect(arenaDisplayText('$1,250.50 / ＄5 / ﹩2')).toBe('1,250.50 / 5 / 2');
    expect(arenaDisplayText('\u{1F4B2}5 / \u{1F4B0}$25 / \u{1F4B5}54')).toBe('5 / 25 / 54');
    expect(titleCase('win $25')).toBe('Win 25');
    expect(formatPopupText('paid you $49.95')).toBe('Paid You 49.95');
  });

  it('renders dynamic children, nested arrays, portals destination copy and accessible labels without dollars', () => {
    const name = 'Sunday Deep Stack Satellite $5';
    const html = renderToStaticMarkup(
      <section title={name} aria-label={`Open ${name}`}>
        <h2>{name}</h2>
        <span>{['$5', [' / ', '$54']]}</span>
        <img alt="$25 Prize" src="/prize.png" />
        <input placeholder="$5" defaultValue="$25" />
        <textarea defaultValue="$54" />
        <select defaultValue="$id">
          <option value="$id">$25 Tournament</option>
        </select>
      </section>
    );
    expect(html).toContain('Sunday Deep Stack Satellite 5');
    expect(html).toContain('value="$id"');
    expect(html.replace('value="$id"', '')).not.toContain('$');
    expect(name).toContain('$5');
  });

  it('normalizes standalone worker notifications before display, preserving event identity', async () => {
    const handlers: Array<(event: unknown) => void> = [];
    const displayed: Array<{ title: string; options: { body: string; tag: string } }> = [];
    const self = {
      addEventListener: (type: string, handler: (event: unknown) => void) => {
        if (type === 'message') handlers.push(handler);
      },
      clients: { matchAll: async () => [] },
      registration: {
        showNotification: (title: string, options: { body: string; tag: string }) =>
          displayed.push({ title, options }),
      },
    };
    runInNewContext(readFileSync('public/sw-bus.js', 'utf8'), { self });
    const event = {
      data: {
        type: 'BUS_EVENT',
        event: { type: 'CLUB_JOINED', payload: { clubName: 'Satellite $5' } },
      },
    };
    handlers.forEach((handler) => handler(event));
    await Promise.resolve();
    await Promise.resolve();
    expect(displayed).toHaveLength(1);
    expect(displayed[0].options.body).toBe('Satellite 5');
    expect(displayed[0].options.tag).toBe('bus-CLUB_JOINED');
    expect(event.data.event.payload.clubName).toBe('Satellite $5');
  });

  it('keeps machine identifiers, passwords, callbacks and component model data intact', () => {
    const onClick = () => {};
    const node = jsx('a', { href: '/clubs/$id', id: '$id', onClick, children: '$25' });
    expect(node.props).toMatchObject({ href: '/clubs/$id', id: '$id', onClick, children: '25' });
    const password = jsx('input', { type: 'password', value: '$secret' });
    expect(password.props.value).toBe('$secret');
    const model = { name: '$5', balance: 54 };
    const Component = () => null;
    expect(jsx(Component, { model }).props.model).toBe(model);
  });

  it('retains the existing no-decoration source guard while removing dollar-bearing pictograms', () => {
    expect(
      execFileSync(process.execPath, ['scripts/ci/check-no-emoji.mjs'], {
        encoding: 'utf8',
      })
    ).toContain('OK - no emoji in player-facing code');
  });

  it('registers the generated runtime imports without raising the orphan baseline', () => {
    const report = JSON.parse(
      execFileSync(process.execPath, ['scripts/ci/report-orphan-modules.mjs', '--json'], {
        encoding: 'utf8',
      })
    );
    expect(report.orphans.length).toBeLessThanOrEqual(report.baseline);
    expect(report.orphans).not.toContain('src/lib/arenaDisplay/jsx-runtime.ts');
    expect(report.orphans).not.toContain('src/lib/arenaDisplay/jsx-dev-runtime.ts');
    const entry = JSON.parse(
      readFileSync('scripts/ci/entry-chunk.d/fix-arena-no-dollar-20261009.json', 'utf8')
    );
    expect(entry.modules).toEqual([
      'src/lib/arenaDisplay/jsx-runtime.ts',
      'src/lib/arenaDisplay/text.ts',
    ]);
    expect(entry._owner).toContain('before first paint');
    const config = readFileSync('vite.config.ts', 'utf8');
    for (const file of ['jsx-runtime.ts', 'jsx-dev-runtime.ts'])
      expect(config).toContain(`./src/lib/arenaDisplay/${file}`);
  });

  it('keeps a dollar sign only where vipUsd wrote it: a VIP membership price', () => {
    /* Dan, 2026-12-17: "THEY SHOULD BOTH SAY $1", then priced VIP that way
       everywhere. vipUsd writes WORD JOINER + "$" + digits; nothing else
       survives. The mark travels inside the string, so no element has to
       remember to opt in (the per-element marker it replaced did, and a
       forgotten one printed "1 First Month"). */
    expect(vipUsd(1)).toBe('\u2060$1');
    expect(vipUsd(20)).toBe('\u2060$20');
    expect(arenaDisplayText(`Join For ${vipUsd(1)}`)).toBe('Join For \u2060$1');
    // A plain dollar sign is still stripped, before and after a kept price.
    expect(arenaDisplayText(`$5 Chips, ${vipUsd(20)}/Month, $25`)).toBe(
      '5 Chips, \u2060$20/Month, 25'
    );
    // The mark buys nothing without a digit after it, or before another symbol.
    expect(arenaDisplayText('\u2060$x \u2060＄1 \u2060\u2060$')).toBe(
      '\u2060x \u20601 \u2060\u2060'
    );
    // Pictograms are still removed (two UTF-16 units each).
    expect(arenaDisplayText(`${String.fromCodePoint(0x1f4b2)}5`)).toBe('5');
    // Through the render layer, the formatters and an attribute alike.
    const html = renderToStaticMarkup(
      <button aria-label={`Sign Up For VIP. ${vipUsd(1)} First Month`}>
        <span>{`${vipUsd(1)} First Month`}</span>
        <span>$5 Chips</span>
      </button>
    );
    expect(html).toContain('aria-label="Sign Up For VIP. \u2060$1 First Month"');
    expect(html).toContain('>\u2060$1 First Month<');
    expect(html).toContain('>5 Chips<');
    expect(titleCase(`join for ${vipUsd(1)}`)).toBe('Join For \u2060$1');
    expect(formatPopupText(`paid you $49.95 for ${vipUsd(20)}`)).toBe(
      'Paid You 49.95 For \u2060$20'
    );
  });

  it('pins the files that may price VIP in dollars; a chip amount cannot borrow vipUsd', () => {
    /* git grep exits 1 when nothing matches; that is an answer, not an error. */
    const grep = (...args: string[]) => {
      try {
        return execFileSync('git', ['grep', '--untracked', '-l', ...args, '--', 'src'], {
          encoding: 'utf8',
        }).trim();
      } catch (error) {
        if ((error as { status?: number }).status === 1) return '';
        throw error;
      }
    };
    const users = grep('-E', "from '[^']*arenaDisplay/vipUsd'").split('\n').sort();
    expect(users).toEqual([
      'src/components/messenger/dock/VipOfferCard.tsx',
      'src/config/bankrollChallengeRules.ts',
      'src/hooks/useVipIntroEligibility.ts',
      'src/lib/vipMenuOffer.ts',
      'src/lib/vipWeekOffer.ts',
      'src/pages/BankrollChallengePage.tsx',
      'src/pages/marketplace/MembershipTab.tsx',
    ]);
    // The retired per-element marker is gone everywhere.
    const marker = grep('-e', 'data-usd-price', '-e', 'VIP_USD_PRICE');
    expect(marker).toBe('');
  });

  it('applies the same rule in the production and development runtime', () => {
    expect(createElement('span', { title: '$5' }, '$25').props).toMatchObject({
      title: '5',
      children: '25',
    });
    expect(jsx('span', { children: '$5' }).props.children).toBe('5');
    expect(
      jsxDEV('span', { children: '$5' }, undefined, false, undefined, undefined).props.children
    ).toBe('5');
    for (const config of ['vite.config.ts', 'vite.prerender.config.ts', 'vitest.config.ts']) {
      expect(readFileSync(config, 'utf8')).toContain("jsxImportSource: '@arena-display'");
    }
    expect(
      JSON.parse(readFileSync('tsconfig.app.json', 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
        .compilerOptions.jsxImportSource
    ).toBe('@arena-display');
    for (const source of [
      'src/components/tournament/rankingShareImage.ts',
      'src/components/stats/StatsShareCard.tsx',
      'src/components/games/sceneKit.ts',
    ]) {
      expect(readFileSync(source, 'utf8')).toContain('arenaDisplayText(');
    }
    expect(readFileSync('src/components/table/ThrowableSignatures.css', 'utf8')).not.toContain(
      "content: '$'"
    );
    expect(readFileSync('src/components/table/BBJCelebration.tsx', 'utf8')).not.toContain(
      "fillText('$'"
    );
  });
});
