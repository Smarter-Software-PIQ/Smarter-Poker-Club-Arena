import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { clubDataReportFixture } from '../helpers/club-data-report-fixture.mjs';

const dates = 'dataStart=2026-11-09&dataEnd=2026-11-15';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
for (const entry of [
  'report link',
  'club bookmark',
  'union slug bookmark',
  'union UUID bookmark',
]) {
  test(`union ${entry} opens the inline report with its inclusive dates and BBJ`, async ({
    page,
  }) => {
    page.on('pageerror', (error) => {
      throw error;
    });
    const fixture = await clubDataReportFixture();
    await page.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      })
    );
    const path =
      entry === 'report link'
        ? '/clubs/fixture-union/data'
        : entry === 'club bookmark'
          ? '/clubs/fixture-union/data/advanced'
          : `/unions/${entry.includes('UUID') ? id : 'fixture-union'}/data/advanced`;
    await page.goto(`http://club-data.fixture${path}?${dates}#reconciliation`);
    await page.addStyleTag({ content: fixture.css });
    await page.addScriptTag({ content: fixture.javascript });
    if (entry === 'report link') await page.getByRole('link', { name: 'Game Reports' }).click();
    const report = page.getByRole('region', { name: 'Club Report', exact: true });
    await expect(page).toHaveURL(/\/clubs\/fixture-union\/data\?/);
    const opened = new URL(page.url());
    expect(opened.searchParams.get('report')).toBe('open');
    expect(opened.searchParams.get('dataEnd')).toBe('2026-11-15');
    expect(opened.hash).toBe(entry === 'report link' ? '#club-data-report' : '#reconciliation');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Club Data', exact: true })
    ).toHaveCount(1);
    await expect(report.locator('dl[aria-label="BBJ Totals"]')).toBeVisible();
    await expect(report.getByRole('region', { name: 'Financial Reconciliation' })).toContainText(
      '639.04'
    );
    await page.getByRole('button', { name: 'Close Club Report' }).click();
    await expect(report).toHaveCount(0);
    await expect(page).not.toHaveURL(/report=open/);
    await page.goBack();
    await expect(report.locator('dl[aria-label="BBJ Totals"]')).toBeVisible();
    const reads = await page.evaluate(() =>
      (window as any).fixtureReads.filter((r: any) => r.fn === 'ca_club_data_snapshot_v2')
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads)
      expect(read.args).toMatchObject({
        p_club_id: id,
        p_start: '2026-11-09',
        p_end: '2026-11-15',
      });
  });
}

test('daily summary fits small and wide screens with four totals and one calendar', async ({
  page,
}) => {
  const fixture = await clubDataReportFixture();
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
    })
  );
  await page.goto('http://club-data.fixture/clubs/fixture-union/data');
  await page.addStyleTag({ content: fixture.css });
  await page.addScriptTag({ content: fixture.javascript });
  const window = page.getByRole('group', { name: 'Date Range', exact: true });
  await expect(window.getByRole('button')).toHaveText(['1 Day', '7 Days', '14 Days', 'Calendar']);
  const totals = page.locator('dl[aria-label="Club Totals"]');
  await expect(totals.locator('dt')).toHaveText(['Total Winnings', 'MTT Winnings', 'Fee', 'Games']);
  await expect(page.getByRole('button', { name: 'Open Club Report' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Club Data' })).toHaveCount(1);
  await expect(page.locator('section').filter({ has: window })).not.toContainText(
    /AM|Chicago Time|Pacific Calendar Dates/
  );
  const mast = page.locator('.arena-workspace-mast');
  const help = mast.getByRole('button', { name: 'Page Help' });
  await expect(page.getByRole('button', { name: 'Page Help' })).toHaveCount(1);
  const title = mast.getByRole('heading', { level: 1 });
  await expect(title).toHaveCSS('color', 'rgb(244, 249, 255)');
  await expect(title).toHaveCSS('background-image', 'none');
  await help.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Club Data' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeFocused();
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    const [frame, button, words] = await Promise.all([
      mast.boundingBox(),
      help.boundingBox(),
      title.boundingBox(),
    ]);
    expect(button!.y - frame!.y).toBeGreaterThanOrEqual(0);
    expect(button!.y - frame!.y).toBeLessThan(16);
    expect(frame!.x + frame!.width - button!.x - button!.width).toBeLessThan(16);
    expect(button!.x + button!.width).toBeLessThanOrEqual(frame!.x + frame!.width);
    expect(button!.width).toBeGreaterThanOrEqual(44);
    expect(button!.height).toBeGreaterThanOrEqual(44);
    expect(words!.x + words!.width).toBeLessThanOrEqual(button!.x);
    const edges = await page.locator('.arena-workspace').evaluate((workspace) => {
      const shell = workspace.parentElement!.getBoundingClientRect();
      const mast = workspace.querySelector('.arena-workspace-mast')!.getBoundingClientRect();
      const cases = [...workspace.querySelectorAll('.arena-case')].map((section) =>
        section.getBoundingClientRect()
      );
      return {
        available: shell.width,
        used: workspace.getBoundingClientRect().width,
        cases: cases.map((r) =>
          Math.max(Math.abs(r.left - mast.left), Math.abs(r.right - mast.right))
        ),
      };
    });
    expect(Math.abs(edges.available - edges.used)).toBeLessThanOrEqual(1);
    expect(edges.cases).toHaveLength(3);
    for (const error of edges.cases) expect(error).toBeLessThanOrEqual(1);
  }
  await window.getByRole('button', { name: 'Calendar' }).click();
  const picker = page.getByRole('dialog', { name: 'Select Dates' });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: 'Apply Dates' }).click();
  await expect(picker).toHaveCount(0);
});

test('filtered Report keeps one question through real navigation and breakdown actions', async ({
  page,
}) => {
  const fixture = await clubDataReportFixture();
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
  );
  await page.goto(
    'http://club-data.fixture/clubs/fixture-union/data?dataStart=2026-11-09&dataEnd=2026-11-15&dataGame=OMAHA&dataStakes=HIGH&dataSearch=River'
  );
  await page.addStyleTag({ content: fixture.css });
  await page.addScriptTag({ content: fixture.javascript });
  await page.getByRole('link', { name: 'Game Reports' }).click();
  await expect(page).toHaveURL(/dataGame=OMAHA&dataStakes=HIGH&dataSearch=River/);
  const report = page.getByRole('region', { name: 'Club Report', exact: true });
  await expect(report.getByRole('region', { name: 'Report Dates And Definitions' })).toContainText(
    'Nov 9, 2026 Through Nov 15, 2026 Pacific Calendar Dates'
  );
  await report.getByRole('button', { name: 'View Contributing Games', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Games', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(page).toHaveURL(/dataTab=games/);
  await report.getByRole('button', { name: 'Cross Day Cash', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Contributing Game Source' })).toContainText(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  );
  await page.getByRole('button', { name: 'Close Source Details' }).click();
  const reads = await page.evaluate(() =>
    (window as any).fixtureReads.filter((r: any) => r.fn === 'ca_club_data_snapshot_v2')
  );
  expect(reads.length).toBeGreaterThan(0);
  for (const r of reads)
    expect(r.args).toMatchObject({
      p_start: '2026-11-09',
      p_end: '2026-11-15',
      p_game: 'OMAHA',
      p_stakes: 'HIGH',
      p_search: 'River',
    });
});

test('daily and inline report share rolling presets and saved filters through reload', async ({
  page,
}) => {
  const fixture = await clubDataReportFixture();
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
  );
  await page.addInitScript(() => {
    (window as any).fixturePreferences = {
      'club/ClubDataSimplePage:game': 'OMAHA',
      'club/ClubDataPage:game': 'HOLDEM',
    };
  });
  await page.goto('http://club-data.fixture/clubs/fixture-union/data/advanced');
  const mount = async () => {
    await page.addStyleTag({ content: fixture.css });
    await page.addScriptTag({ content: fixture.javascript });
  };
  const windows = () =>
    page.evaluate(() => {
      const reads = (window as any).fixtureReads ?? [];
      return ['ca_club_data_screen', 'ca_club_data_snapshot_v2'].map((fn) => {
        const a = reads.filter((r: any) => r.fn === fn).at(-1)?.args;
        return a ? [1 + (Date.parse(a.p_end) - Date.parse(a.p_start)) / 86400000, a.p_game] : null;
      });
    });
  await mount();
  const report = page.getByRole('region', { name: 'Club Report', exact: true });
  await report.getByRole('button', { name: '30 Days', exact: true }).click();
  await expect.poll(windows).toEqual([
    [30, 'OMAHA'],
    [30, 'OMAHA'],
  ]);
  const daily = page
    .locator('section.arena-case')
    .filter({ has: page.getByRole('group', { name: 'Date Range', exact: true }) })
    .last();
  await daily.getByRole('button', { name: '7 Days', exact: true }).click();
  await expect.poll(windows).toEqual([
    [7, 'OMAHA'],
    [7, 'OMAHA'],
  ]);
  await page.goBack();
  await expect.poll(windows).toEqual([
    [30, 'OMAHA'],
    [30, 'OMAHA'],
  ]);
  await page.reload();
  await mount();
  await expect.poll(windows).toEqual([
    [30, 'OMAHA'],
    [30, 'OMAHA'],
  ]);
});

test('opening the report keeps Today live while dated bookmarks stay pinned at Pacific midnight', async ({
  page,
}) => {
  const fixture = await clubDataReportFixture();
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
  );
  const lastEnds = () =>
    page.evaluate(() =>
      ['ca_club_data_screen', 'ca_club_data_snapshot_v2'].map(
        (fn) => (window as any).fixtureReads?.filter((r: any) => r.fn === fn).at(-1)?.args.p_end
      )
    );
  for (const pinned of [false, true]) {
    await page.clock.setFixedTime(new Date('2026-11-24T18:00:00Z'));
    await page.goto(
      'http://club-data.fixture/clubs/fixture-union/data' + (pinned ? '?dataEnd=2026-11-24' : '')
    );
    await page.addStyleTag({ content: fixture.css });
    await page.addScriptTag({ content: fixture.javascript });
    await page.getByRole('link', { name: 'Game Reports' }).click();
    await expect.poll(lastEnds).toEqual(['2026-11-24', '2026-11-24']);
    await page.clock.setFixedTime(new Date('2026-11-25T08:00:01Z'));
    await page.evaluate(() => {
      (window as any).fixtureReads = [];
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const end = pinned ? '2026-11-24' : '2026-11-25';
    await expect.poll(lastEnds).toEqual([end, end]);
  }
});

test('populated Club Pulse comparisons and reporting dates fit the report down to 320px and 200% text', async ({
  page,
}) => {
  const fixture = await clubDataReportFixture();
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
    })
  );
  await page.goto(`http://club-data.fixture/clubs/fixture-union/data?report=open&${dates}`);
  await page.addStyleTag({ content: readFileSync('src/styles/globals.css', 'utf8') });
  await page.addStyleTag({ content: fixture.css });
  await page.evaluate(() => {
    Object.assign(window, {
      fixtureInvoices: [
        {
          invoice_id: 'fixture-invoice',
          status: 'generated',
          overdue: false,
          paid_total: 0,
          outstanding: 250.25,
          amount: 250.25,
          direction: 'club_owes_union',
          message_sent: false,
          breakdown: null,
          issued_at: '2026-11-23T08:00:00Z',
          due_at: '2026-11-27T02:00:00Z',
          period_start: '2026-11-16T08:00:00Z',
          period_end: '2026-11-23T08:00:00Z',
        },
      ],
    });
  });
  await page.addScriptTag({ content: fixture.javascript });
  const report = page.locator('[data-page="club-data"]');
  const summary = report.locator('[aria-label="Club Performance Summary"]');
  await expect(summary.getByText('-415.25 Vs Prev 7 Days')).toBeVisible();
  const statement = report.getByRole('region', { name: 'Union Statement' });
  const period = statement.getByText('Nov 16, 2026 2:00 AM To Nov 23, 2026 2:00 AM Chicago Time', {
    exact: true,
  });
  await expect(period).toBeVisible();
  for (const [width, size] of [
    [1280, 100],
    [768, 100],
    [393, 100],
    [320, 100],
    [320, 200],
  ]) {
    await page.setViewportSize({ width, height: 850 });
    await page.evaluate((scale) => {
      document.documentElement.style.fontSize = scale + '%';
    }, size);
    const excess = await report.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(excess, `report at ${width}px and ${size}%`).toBeLessThanOrEqual(1);
    const dateFits = await period.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const row = element.parentElement!.getBoundingClientRect();
      return Array.from(range.getClientRects()).every(
        (line) => line.left >= row.left - 1 && line.right <= row.right + 1
      );
    });
    expect(dateFits, `statement period at ${width}px and ${size}%`).toBe(true);
    const overhang = await summary.evaluate((grid) =>
      Math.max(
        ...[...grid.children].flatMap((tile) => {
          const bounds = tile.getBoundingClientRect();
          return [...tile.querySelectorAll('dt, dd, dd span')].map((child) => {
            const text = document.createRange();
            text.selectNodeContents(child);
            const r = text.getBoundingClientRect();
            return Math.max(0, bounds.left - r.left, r.right - bounds.right);
          });
        })
      )
    );
    expect(
      overhang,
      `figures inside their own tiles at ${width}px and ${size}%`
    ).toBeLessThanOrEqual(1);
  }
});

test('game cards and ledger keep mobile results readable and open the same source', async ({
  page,
}) => {
  const fixture = await clubDataReportFixture();
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>* { box-sizing:border-box }body { margin:0 }</style><div id="root"></div>',
    })
  );
  await page.goto('http://club-data.fixture/clubs/fixture-union/data');
  await page.addStyleTag({ content: fixture.css });
  await page.addScriptTag({ content: fixture.javascript });
  const games = page.getByRole('list', { name: 'Games', exact: true });
  const source = games.getByRole('button', { name: 'Cross Day Cash', exact: true });
  for (const view of ['cards', 'ledger']) {
    if (view === 'ledger') await page.getByRole('button', { name: 'Game Ledger' }).click();
    await expect(games).toHaveAttribute('data-view', view);
    await expect(source).toBeVisible();
    for (const width of [320, 375, 393]) {
      await page.setViewportSize({ width, height: 860 });
      const overflow = await page.locator('.arena-workspace').evaluate((shell) => {
        const fields = shell.querySelectorAll<HTMLElement>('dl dd, li, li span, button, input');
        return [shell, ...fields]
          .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.tagName + ' ' + el.textContent?.slice(0, 48));
      });
      expect(overflow).toEqual([]);
    }
    await source.click();
    const dialog = page.getByRole('dialog', { name: 'Contributing Game Source' });
    await expect(dialog).toContainText('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    await expect(dialog).toContainText('-7,673.44');
    await dialog.getByRole('button', { name: 'Close Source Details' }).click();
  }
});
