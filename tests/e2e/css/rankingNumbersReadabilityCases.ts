import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * RANKING CHIP COUNTS, BIG BLINDS AND ROW FIGURES STAY READABLE (2026-12-12)
 *
 * The console skin (MttConsole.css) switched `.rk-panel` to `'DIN Condensed'`
 * and scaled player names (`.rk-main .tl-name`) to 20px and `.rk-sub` to 14px
 * in `'Arial Narrow'`, but hid `.rk-nums` on registering tournaments and left
 * the right-side chip counts (`.tl-num`) at 14px desktop / 13px mobile and BB
 * counts (`.rk-bb` via `.tl-sub`) at 10px in ultra-narrow `'DIN Condensed'`.
 * Meanwhile `TournamentLobbySmarterDesign.css` overrode all `.tl-sub` to
 * `#9fbacc`, flattening `.rk-delta--up` and `.rk-delta--down` flash colours,
 * and `HeroPin.css` / `WatchModal` kept the same 13px/10px fallbacks.
 *
 * This loads the real stylesheet stack in the exact order `TournamentDetails`
 * imports it and measures computed sizes, families, colours and bounding boxes
 * at phone and desktop widths.
 */
const SHEETS = [
  'src/components/table/TournamentLobbyModal.css',
  'src/pages/tournament/TournamentDetails.css',
  'src/components/lobby/ArenaWorkspace.css',
  'src/pages/tournament/TournamentLobbySmarterDesign.css',
  'src/components/lobby/ArenaLobbyConsole.css',
  'src/components/lobby/MttConsole.css',
  'src/components/lobby/MttSurfaces.css',
  'src/styles/tournament-lobby-3d.css',
  'src/components/tournament/details/HeroPin.css',
  'src/components/tournament/details/RankingTab.css',
  'src/components/tournament/details/TablesTab.css',
  'src/components/tournament/details/UnionsTab.css',
  'src/components/tournament/details/RewardsTab.css',
  'src/components/tournament/details/EntriesTab.css',
  'src/pages/tournament/TournamentResultsPage.css',
];

function rankingMarkup(): string {
  return `
    <div class="tlm-overlay tlm-overlay--full" style="position:static;min-height:100vh">
      <div class="tlm-panel tlm-panel--full" style="height:auto;overflow:visible">
        <div class="tlm-body" style="overflow:visible">
          <div class="tournament-details console-lobby arena-workspace" data-embedded="true" style="--details-h:844px">
            <div class="details-content" role="tabpanel">
              <div class="tl-panel rk-panel" data-registering="false">
                <div class="rk-money rk-money--away">
                  <span class="rk-money__label">To The Money</span>
                  <span class="rk-money__value">14 To Bust</span>
                </div>

                <div class="rk-hero">
                  <div class="rk-hero__head">
                    <span class="rk-hero__label">Your Current Position</span>
                    <span class="rk-hero__head-right">
                      <span class="tl-badge" data-probe="hero-avg-pct">128% Avg</span>
                      <span class="rk-hero__rank">69th</span>
                    </span>
                  </div>
                  <div class="rk-hero__figures">
                    <span class="rk-hero__figure">
                      <span class="tl-stat__label">Chips</span>
                      <span class="tl-num tl-num--accent" data-probe="hero-chips">1,252,634</span>
                    </span>
                    <span class="rk-hero__figure">
                      <span class="tl-stat__label">Big Blinds</span>
                      <span class="tl-num" data-probe="hero-bb">156</span>
                    </span>
                    <span class="rk-hero__figure">
                      <span class="tl-stat__label">Off The Lead</span>
                      <span class="tl-num rk-hero__behind" data-probe="hero-gap">412,500</span>
                    </span>
                  </div>
                </div>

                <div class="rk-follow-pin" data-probe="follow-pin">
                  <div class="rk-follow-pin__info">
                    <span class="rk-follow-pin__eyebrow">Following</span>
                    <span class="rk-follow-pin__name">Mongo <span class="rk-follow-pin__rank">#69</span></span>
                    <span class="rk-follow-pin__meta">152,634 Chips · 19 BB · Table 61</span>
                  </div>
                  <div class="rk-follow-pin__actions">
                    <button type="button" class="rk-ctrl-btn" data-probe="follow-jump-btn">Jump To Row</button>
                  </div>
                </div>

                <div class="tl-section-head rk-head">
                  <h3>Ranking <span class="tl-badge">BBA</span> <span class="rk-live-dot" data-probe="live-dot">Live</span></h3>
                  <span class="tl-section-note" data-probe="blind-header">Lv 12 · 4K/8K (8K BBA)</span>
                </div>

                <div class="rk-meter-legend">
                  <span class="rk-meter-legend__item"><span class="rk-meter-legend__swatch rk-meter-legend__swatch--above"></span>Above Avg</span>
                  <span class="rk-meter-legend__item"><span class="rk-meter-legend__swatch rk-meter-legend__swatch--below"></span>Below Avg</span>
                  <span class="rk-meter-legend__item"><span class="rk-meter-legend__tick"></span>Avg Marker</span>
                </div>

                <div class="rk-controls">
                  <div class="rk-search-wrap">
                    <input type="search" class="rk-search" placeholder="Search Player Or Table" data-probe="rk-search" />
                  </div>
                  <div class="rk-control-pills">
                    <button type="button" class="rk-ctrl-btn rk-ctrl-btn--on" data-probe="rk-ctrl-toggle">Chips First</button>
                    <button type="button" class="rk-ctrl-btn" data-probe="rk-ctrl-active">Active Only</button>
                    <button type="button" class="rk-ctrl-btn" data-probe="rk-ctrl-jump">Jump To Me</button>
                  </div>
                </div>

                <ul class="tl-list tl-scroll rk-list" style="--rk-nums-min-w:86px">
                  <li class="rk-item">
                    <button type="button" class="tl-row rk-row tl-row--interactive" data-probe="row-standard">
                      <span class="tl-rank rk-rank" data-probe="rank-2digit">
                        <span class="rk-rank__num">66</span>
                        <span class="rk-rank__move rk-rank__move--up" data-probe="rank-up">&#9650;2</span>
                      </span>
                      <span class="tl-avatar rk-avatar" aria-hidden="true">IP</span>
                      <span class="rk-main">
                        <span class="rk-nameline">
                          <span class="tl-name" data-probe="player-name">ipatel</span>
                          <span class="rk-table-number" data-probe="table-number">Table 68</span>
                          <span class="tl-badge" data-probe="row-badge">Yours</span>
                        </span>
                        <span class="rk-subline">
                          <span class="tl-sub rk-sub" data-probe="row-sub">Tap To Observe Table</span>
                          <span class="tl-badge tl-badge--good">Add-On</span>
                          <span class="tl-badge tl-badge--good rk-bounty" data-probe="bounty-pill">KO 250</span>
                        </span>
                        <span class="tl-meter rk-meter" aria-hidden="true">
                          <span class="tl-meter__fill" style="width:42%"></span>
                          <span class="tl-meter__mark" style="left:55%"></span>
                        </span>
                      </span>
                      <span class="rk-nums">
                        <span class="tl-num" data-probe="row-chips">161,431</span>
                        <span class="tl-sub rk-bb" data-probe="row-bb">20 BB</span>
                      </span>
                    </button>
                  </li>

                  <li class="rk-cutoff" role="separator" data-probe="paid-cutoff">
                    <span>Paid Places Above · Top 66 Paid</span>
                  </li>

                  <li class="rk-item">
                    <button type="button" class="tl-row rk-row tl-row--interactive rk-row--moved rk-row--up" data-probe="row-long-up">
                      <span class="tl-rank rk-rank" data-probe="rank-4digit">
                        <span class="rk-rank__num">1,024</span>
                        <span class="rk-rank__move rk-rank__move--down" data-probe="rank-down">&#9660;3</span>
                      </span>
                      <span class="tl-avatar rk-avatar" aria-hidden="true">MA</span>
                      <span class="rk-main">
                        <span class="rk-nameline">
                          <span class="tl-name">Maximilian_Alexander_VII</span>
                          <span class="rk-table-number">Table 112</span>
                          <span class="tl-badge">Yours</span>
                        </span>
                        <span class="rk-subline">
                          <span class="tl-sub rk-sub">Tap To Observe Table</span>
                          <span class="tl-badge">2 Rebuys</span>
                          <span class="tl-badge tl-badge--good">Add-On</span>
                        </span>
                        <span class="tl-meter rk-meter" aria-hidden="true">
                          <span class="tl-meter__fill" style="width:88%"></span>
                          <span class="tl-meter__mark" style="left:55%"></span>
                        </span>
                      </span>
                      <span class="rk-nums">
                        <span class="tl-num">1,234,500</span>
                        <span class="tl-sub rk-bb">154 BB</span>
                        <span class="tl-sub rk-delta rk-delta--up" data-probe="delta-up">+42,500</span>
                      </span>
                    </button>
                  </li>

                  <li class="rk-item">
                    <button type="button" class="tl-row rk-row tl-row--interactive rk-row--moved rk-row--down" data-probe="row-down">
                      <span class="tl-rank rk-rank"><span class="rk-rank__num">71</span></span>
                      <span class="tl-avatar rk-avatar" aria-hidden="true">RN</span>
                      <span class="rk-main">
                        <span class="rk-nameline">
                          <span class="tl-name">rosanguyen</span>
                          <span class="rk-table-number">Table 23</span>
                        </span>
                        <span class="rk-subline">
                          <span class="tl-sub rk-sub">Tap To Observe Table</span>
                        </span>
                        <span class="tl-meter rk-meter" aria-hidden="true">
                          <span class="tl-meter__fill tl-meter__fill--under" style="width:18%"></span>
                        </span>
                      </span>
                      <span class="rk-nums">
                        <span class="tl-num">38,400</span>
                        <span class="tl-sub rk-bb rk-bb--short" data-probe="short-bb">4.8 BB</span>
                        <span class="tl-sub rk-delta rk-delta--down" data-probe="delta-down">-18,000</span>
                      </span>
                    </button>
                  </li>

                  <li class="rk-item">
                    <div class="tl-row rk-row rk-row--static tl-row--eliminated" data-probe="row-won">
                      <span class="tl-rank rk-rank"><span class="rk-rank__num">12</span></span>
                      <span class="tl-avatar rk-avatar" aria-hidden="true">DC</span>
                      <span class="rk-main">
                        <span class="rk-nameline">
                          <span class="tl-name">DarkCaptain</span>
                        </span>
                        <span class="rk-subline">
                          <span class="tl-sub rk-sub">Busted 12th</span>
                        </span>
                      </span>
                      <span class="rk-nums">
                        <span class="tl-num tl-num--accent" data-probe="won-amount">420</span>
                        <span class="tl-sub rk-won" data-probe="won-label">Won</span>
                      </span>
                    </div>
                  </li>

                  <li class="rk-item">
                    <div class="tl-row rk-row rk-row--static rk-row--satellite-award" data-probe="row-sat">
                      <span class="tl-rank rk-rank"><span class="rk-rank__num">1</span></span>
                      <span class="tl-avatar rk-avatar" aria-hidden="true">SW</span>
                      <span class="rk-main">
                        <span class="rk-nameline">
                          <span class="tl-name">SatWinner</span>
                        </span>
                        <span class="rk-subline">
                          <span class="tl-sub rk-sub">Qualified</span>
                        </span>
                      </span>
                      <span class="rk-nums">
                        <span class="tl-num tl-num--accent" data-probe="sat-award">Seat Into Nightly 20K + 150 Chips</span>
                        <span class="tl-sub rk-won">Won</span>
                      </span>
                    </div>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="rk-modal" data-probe="watch-modal" style="margin:12px auto">
      <div class="rk-modal__player">
        <span class="tl-avatar" aria-hidden="true">IP</span>
        <span class="rk-modal__who">
          <span class="tl-name" data-probe="modal-name">ipatel</span>
          <span class="tl-sub" data-probe="modal-table">Table 68</span>
        </span>
        <span class="rk-modal__stack">
          <span class="tl-num tl-num--accent" data-probe="modal-chips">161,431</span>
          <span class="tl-sub" data-probe="modal-bb">20 BB</span>
        </span>
      </div>
      <div class="rk-modal__peek" data-probe="modal-peek">
        <span class="rk-modal__peek-stat">7/9 Seated · Avg 142,500 (17 BB)</span>
        <span class="rk-modal__peek-others">Also Seated: BLUFFROCK, Mongo, Sir Moe</span>
      </div>
    </div>
  `;
}

function siblingTabsMarkup(): string {
  return `
    <div class="tournament-details console-lobby arena-workspace" data-embedded="true" style="--details-h:auto">
      <div class="details-content" style="overflow:visible">
        <div class="tl-panel tt-panel">
          <div class="tl-row tt-row">
            <div class="tt-row__top">
              <span class="tt-title">
                <span class="tt-index" data-probe="tt-index">#1</span>
                <span class="tl-name tt-name" data-probe="tt-name">Table 68</span>
              </span>
              <span class="tt-seats"><span class="tt-seatnum" data-probe="tt-seatnum">8/9</span></span>
            </div>
            <div class="tt-figures">
              <span class="tt-fig">
                <span class="tl-stat__label">Average Stack</span>
                <span class="tl-num tt-figvalue" data-probe="tt-fig">152,634</span>
              </span>
            </div>
          </div>
        </div>

        <div class="tl-panel un-panel">
          <div class="un-card">
            <div class="un-card__head">
              <span class="un-club-name" data-probe="un-club">Shark Club</span>
              <span class="un-count" data-probe="un-count">14</span>
            </div>
            <div class="un-player">
              <span class="un-face">MO</span>
              <span class="un-player__id">
                <span class="tl-name" data-probe="un-name">Mongo</span>
                <span class="tl-sub" data-probe="un-sub">152,634 Chips · 19 BB</span>
              </span>
              <span class="tl-badge" data-probe="un-badge">Active</span>
            </div>
          </div>
        </div>

        <div class="tl-panel rw">
          <div class="tl-row rw-row rw-row--p1">
            <span class="rw-rank" data-probe="rw-rank">1st</span>
            <span class="rw-row__mid">
              <span class="tl-name" data-probe="rw-name">ChampionPlayer</span>
              <span class="rw-pct" data-probe="rw-pct">25.0%</span>
            </span>
            <span class="rw-award">
              <span class="rw-prize" data-probe="rw-prize">5,000</span>
              <span class="rw-pct" data-probe="rw-award-pct">25.0%</span>
            </span>
          </div>
        </div>

        <div class="tl-panel et-panel">
          <div class="tl-row et-row">
            <span class="et-ordinal" data-probe="et-ordinal">128</span>
            <span class="tl-avatar">MO</span>
            <span class="et-identity">
              <span class="tl-name">Mongo</span>
              <span class="et-id" data-probe="et-id">ID 44812</span>
            </span>
            <span class="et-marks">
              <span class="tl-badge" data-probe="et-badge">2 Rebuys</span>
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class="tournament-results-page arena-workspace" style="padding:8px">
      <div class="tr-event__head">
        <span class="tr-event__name" data-probe="tr-title">Nightly 20K</span>
        <span class="tr-event__pool" data-probe="tr-pool">20,000</span>
      </div>
      <div class="tr-standing-row" data-probe="tr-row">
        <span class="tr-standing__pos" data-probe="tr-pos">1st</span>
        <span class="tr-standing__name" data-probe="tr-name">Mongo</span>
        <span class="tr-standing__kos">4</span>
        <span class="tr-standing__bounty tr-standing__bounty--paid">420</span>
        <span class="tr-standing__total tr-standing__total--paid" data-probe="tr-total">5,420</span>
      </div>
    </div>
  `;
}

export function registerRankingNumbersReadabilityCases() {
  for (const [width, height] of [
    [375, 667],
    [393, 852],
    [1280, 720],
  ] as const) {
    test(`ranking chip counts, BB counts and row figures stay readable and contained at ${width}x${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const styles = SHEETS.map((p) => readFileSync(p, 'utf8')).join('\n');
      await page.setContent(
        `<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;background:#020911}${styles}</style>${rankingMarkup()}`
      );

      const m = await page.evaluate(() => {
        const read = (probe: string) => {
          const el = document.querySelector<HTMLElement>(`[data-probe="${probe}"]`)!;
          const cs = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return {
            fontSize: parseFloat(cs.fontSize),
            fontFamily: cs.fontFamily,
            color: cs.color,
            rect: {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            },
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          };
        };

        const rowGeometry = (probe: string) => {
          const row = document.querySelector<HTMLElement>(`[data-probe="${probe}"]`)!;
          const rowRect = row.getBoundingClientRect();
          const rank = row.querySelector<HTMLElement>('.rk-rank')!.getBoundingClientRect();
          const avatar = row.querySelector<HTMLElement>('.rk-avatar')!.getBoundingClientRect();
          const main = row.querySelector<HTMLElement>('.rk-main')!.getBoundingClientRect();
          const nums = row.querySelector<HTMLElement>('.rk-nums')!.getBoundingClientRect();
          return {
            rowRight: rowRect.right,
            rankFits: rank.left >= rowRect.left - 0.5 && rank.right <= avatar.left + 0.5,
            avatarFits: avatar.right <= main.left + 0.5,
            numsFits: nums.left >= main.right - 0.5 && nums.right <= rowRect.right + 0.5,
            rankClipped:
              row.querySelector<HTMLElement>('.rk-rank')!.scrollWidth >
              row.querySelector<HTMLElement>('.rk-rank')!.clientWidth + 1,
          };
        };

        const heroFigures = [...document.querySelectorAll<HTMLElement>('.rk-hero__figure')].map(
          (fig) => {
            const box = fig.getBoundingClientRect();
            const num = fig.querySelector<HTMLElement>('.tl-num')!;
            const numRect = num.getBoundingClientRect();
            return {
              fontSize: parseFloat(getComputedStyle(num).fontSize),
              fits: numRect.right <= box.right + 0.5 && numRect.left >= box.left - 0.5,
            };
          }
        );

        return {
          pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
          playerName: read('player-name'),
          rowSub: read('row-sub'),
          rowChips: read('row-chips'),
          rowBb: read('row-bb'),
          rank2: read('rank-2digit'),
          tableNumber: read('table-number'),
          rowBadge: read('row-badge'),
          deltaUp: read('delta-up'),
          deltaDown: read('delta-down'),
          shortBb: read('short-bb'),
          rankUp: read('rank-up'),
          rankDown: read('rank-down'),
          ctrlToggle: read('rk-ctrl-toggle'),
          followJump: read('follow-jump-btn'),
          wonAmount: read('won-amount'),
          wonLabel: read('won-label'),
          satAward: read('sat-award'),
          modalChips: read('modal-chips'),
          modalBb: read('modal-bb'),
          heroFigures,
          standardRow: rowGeometry('row-standard'),
          longRow: rowGeometry('row-long-up'),
        };
      });

      // Right-side chip stack matches the 20px player name scale at every width.
      expect(m.rowChips.fontSize, 'chip count font size').toBeGreaterThanOrEqual(20);
      expect(m.rowChips.fontSize, 'chip count matches player name').toBe(m.playerName.fontSize);
      expect(m.rowChips.fontFamily, 'chip count does not fall back to DIN Condensed').not.toMatch(
        /DIN Condensed/i
      );

      // BB count, live chip delta, and "Won" label stay clearly readable (>= 15px, never 10px).
      expect(m.rowBb.fontSize, 'BB count font size').toBeGreaterThanOrEqual(15);
      expect(m.rowBb.fontFamily, 'BB count does not fall back to DIN Condensed').not.toMatch(
        /DIN Condensed/i
      );
      expect(m.deltaUp.fontSize, 'up-delta font size').toBeGreaterThanOrEqual(15);
      expect(m.deltaDown.fontSize, 'down-delta font size').toBeGreaterThanOrEqual(15);
      expect(m.wonLabel.fontSize, 'Won label font size').toBeGreaterThanOrEqual(15);
      expect(m.wonAmount.fontSize, 'Won prize amount font size').toBeGreaterThanOrEqual(20);
      expect(m.satAward.fontSize, 'satellite award text font size').toBeGreaterThanOrEqual(16);

      // #SmarterDesign preserves directional deltas, short-stack red, and rank-movement colours.
      expect(m.deltaUp.color, 'positive delta stays cyan').toBe('rgb(116, 223, 255)');
      expect(m.deltaDown.color, 'negative delta stays refusal red').toBe('rgb(255, 180, 180)');
      expect(m.shortBb.color, 'short-stack BB stays refusal red').toBe('rgb(255, 180, 180)');
      expect(m.rankUp.color, 'rank climb stays cyan').toBe('rgb(116, 223, 255)');
      expect(m.rankDown.color, 'rank drop stays refusal red').toBe('rgb(255, 180, 180)');

      // New interactive Ranking buttons keep the 44px touch floor.
      expect(
        m.ctrlToggle.rect.height,
        'Ranking toggle button meets 44px touch floor'
      ).toBeGreaterThanOrEqual(44);
      expect(
        m.followJump.rect.height,
        'Follow pin jump button meets 44px touch floor'
      ).toBeGreaterThanOrEqual(44);

      // Sibling row metadata (rank, table label, badges) stays legible without crowding names.
      expect(m.rank2.fontSize, 'rank font size').toBeGreaterThanOrEqual(15);
      expect(m.tableNumber.fontSize, 'table label font size').toBeGreaterThanOrEqual(12);
      expect(m.tableNumber.fontFamily, 'table label avoids DIN Condensed').not.toMatch(
        /DIN Condensed/i
      );
      expect(m.rowBadge.fontSize, 'row badge font size').toBeGreaterThanOrEqual(10);

      // Pinned hero card and portal WatchModal figures stay readable and contained.
      for (const fig of m.heroFigures) {
        expect(fig.fontSize, 'hero figure font size').toBeGreaterThanOrEqual(17);
        expect(fig.fits, 'hero figure fits inside tile').toBe(true);
      }
      expect(m.modalChips.fontSize, 'watch modal chips font size').toBeGreaterThanOrEqual(20);
      expect(m.modalBb.fontSize, 'watch modal BB font size').toBeGreaterThanOrEqual(15);

      // Zero horizontal overflow or column collision even with 24-char name + 4-digit rank + 7-digit stack.
      expect(m.pageOverflowX, 'no horizontal page overflow').toBeLessThanOrEqual(0);
      for (const [label, geom] of [
        ['standard row', m.standardRow],
        ['long-name 4-digit-rank row', m.longRow],
      ] as const) {
        expect(geom.rankFits, `${label}: rank stays clear of avatar`).toBe(true);
        expect(geom.avatarFits, `${label}: avatar stays clear of main column`).toBe(true);
        expect(geom.numsFits, `${label}: numbers stay clear of main column and inside row`).toBe(
          true
        );
        expect(geom.rankClipped, `${label}: rank number is not clipped`).toBe(false);
      }
    });

    test(`sibling tournament tabs and results page stay readable without DIN Condensed fallback at ${width}x${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const styles = SHEETS.map((p) => readFileSync(p, 'utf8')).join('\n');
      await page.setContent(
        `<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;background:#020911}${styles}</style>${siblingTabsMarkup()}`
      );

      const m = await page.evaluate(() => {
        const read = (probe: string) => {
          const el = document.querySelector<HTMLElement>(`[data-probe="${probe}"]`)!;
          const cs = getComputedStyle(el);
          return { fontSize: parseFloat(cs.fontSize), fontFamily: cs.fontFamily };
        };
        return {
          pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
          ttName: read('tt-name'),
          ttSeatnum: read('tt-seatnum'),
          ttFig: read('tt-fig'),
          unClub: read('un-club'),
          unCount: read('un-count'),
          unSub: read('un-sub'),
          rwRank: read('rw-rank'),
          rwPrize: read('rw-prize'),
          rwPct: read('rw-pct'),
          rwAwardPct: read('rw-award-pct'),
          etOrdinal: read('et-ordinal'),
          etId: read('et-id'),
          etBadge: read('et-badge'),
          trTitle: read('tr-title'),
          trPool: read('tr-pool'),
          trPos: read('tr-pos'),
          trTotal: read('tr-total'),
        };
      });

      expect(m.pageOverflowX, 'sibling tabs have zero horizontal overflow').toBeLessThanOrEqual(0);
      expect(m.ttName.fontSize).toBeGreaterThanOrEqual(18);
      expect(m.ttSeatnum.fontSize).toBeGreaterThanOrEqual(16);
      expect(m.ttFig.fontSize).toBeGreaterThanOrEqual(16);
      expect(m.ttFig.fontFamily).not.toMatch(/DIN Condensed/i);

      expect(m.unClub.fontSize).toBeGreaterThanOrEqual(18);
      expect(m.unCount.fontSize).toBeGreaterThanOrEqual(19);
      expect(m.unSub.fontSize).toBeGreaterThanOrEqual(14);
      expect(m.unSub.fontFamily).not.toMatch(/DIN Condensed/i);

      expect(m.rwRank.fontSize).toBeGreaterThanOrEqual(16);
      expect(m.rwPrize.fontSize).toBeGreaterThanOrEqual(17);
      expect(m.rwPrize.fontFamily).not.toMatch(/DIN Condensed/i);
      expect(m.rwPct.fontSize).toBeGreaterThanOrEqual(13);
      expect(m.rwAwardPct.fontSize).toBeGreaterThanOrEqual(12);

      expect(m.etOrdinal.fontSize).toBeGreaterThanOrEqual(14);
      expect(m.etId.fontSize).toBeGreaterThanOrEqual(14);
      expect(m.etBadge.fontSize).toBeGreaterThanOrEqual(10);
      expect(m.etBadge.fontFamily).not.toMatch(/DIN Condensed/i);

      expect(m.trTitle.fontSize).toBeGreaterThanOrEqual(18);
      expect(m.trPool.fontSize).toBeGreaterThanOrEqual(18);
      expect(m.trPos.fontSize).toBeGreaterThanOrEqual(15);
      expect(m.trTotal.fontSize).toBeGreaterThanOrEqual(15);
    });
  }
}
