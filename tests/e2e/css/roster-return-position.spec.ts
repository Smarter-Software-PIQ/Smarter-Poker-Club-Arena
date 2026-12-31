/** Returning from a Player Record puts the roster back where it was left, and
 * keeps it there while late answers change the height of the cards above.
 * The real page, router, virtual window and stylesheets run in the browser;
 * only the services that would reach an account are replaced. */
import { build } from 'esbuild';
import { expect, test, type Page } from '@playwright/test';

const SERVICES: Record<string, string> = {
  'hooks/useAuthUser': `const actor={user:{id:'viewer-return'}};export const useAuthUser=()=>actor;`,
  'hooks/useMasterBusSubscription': `export const useMasterBusSubscriptions=()=>{};export const useMasterBusSubscription=()=>{};`,
  'hooks/useMasterBusChannel': `export const useMasterBusChannel=()=>{};`,
  'hooks/useMasterBusBroadcastChannel': `export const useMasterBusBroadcastChannel=()=>{};`,
  'components/common/Toast': `const toast={success(){},error(){},info(){}};export const useToast=()=>toast;`,
  'utils/errorReporter': `export const reportError=(e)=>console.error('REPORTED',e);
    export const reportWarning=()=>{};export const reportClientWarning=()=>{};export const captureClientError=()=>{};export const isClientErrorSinkEnabled=()=>false;`,
  'utils/slowLoadMonitor': `export const reportSlowLoadIfNeeded=()=>{};`,
  'hooks/usePlayerPreference': `import {useState} from 'react';export const usePlayerPreference=(_key,value)=>useState(value);`,
  'components/club/watchMemberTable': `export const WATCH_ERROR_MESSAGE='';export const WATCH_LEFT_MESSAGE='';export const watchMemberTable=async()=>({status:'ok'});`,
  'utils/strictClubIdResolver': `export class ClubNotFoundError extends Error{};export const resolveClubUUIDStrict=async()=>'00000000-0000-0000-0000-000000000099';`,
  'lib/supabase': `const answer={data:null,error:null};
    const query=new Proxy({},{get:(_t,k)=>k==='then'?(ok)=>Promise.resolve(answer).then(ok):()=>query});
    export const supabase={from:()=>query,rpc:async()=>answer,auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},channel:()=>query,removeChannel(){}};
    export const getAuthUser=async()=>null;`,
  'lib/profilePresence': `export const PRESENCE_RECHECK_MS=60000;
    export const watchProfilePresence=(ids,cb)=>{const t=setTimeout(()=>cb(new Map(ids.map((id)=>[id,window.fx.onlineNow.includes(id)]))),window.fx.presenceMs);return()=>clearTimeout(t)};
    export const onlineNow=()=>false;export const useOnlineNow=()=>false;`,
  'lib/clubLiveSeats': `export const recheckClubLiveSeats=()=>{};
    export const watchClubLiveSeats=(_c,cb)=>{const t=setTimeout(()=>cb(new Map(),[]),window.fx.presenceMs);return()=>clearTimeout(t)};`,
  'services/ClubRosterService': `
    const wait=(ms)=>new Promise((r)=>setTimeout(r,ms));
    const rows=()=>Array.from({length:727},(_,i)=>{
      const agent=i===1||i===2;const id='p'+i;
      return {user_id:id,alias:'Player '+i,username:'Player '+i,role:agent?'super_agent':'player',player_number:String(1000000+i),
        upline_name:'KingFish',can_view_financials:true,can_view_notes:false,downline_total:0,total_fees:0,downline_fees:0,
        chip_balance:25,player_wallet:25,agent_wallet:null,is_online:window.fx.onlineAtRead.includes(id),is_seated:window.fx.seatedAtRead.includes(id),
        last_login:new Date(Date.now()-864e5*40).toISOString(),joined_at:'2026-01-01T00:00:00Z',avatar_url:null}});
    const service={
      getRosterPage:async(_c,{limit,cursor})=>{await wait(20);const at=cursor?cursor.at:0;const all=rows();const items=all.slice(at,at+limit);
        return {items,next_cursor:{at:at+limit},has_more:at+limit<all.length,filtered_total:all.length}},
      getSummary:async()=>{await wait(20);return {viewer_role:'owner',capabilities:{can_view_financials:true,can_export:true,can_manage_members:true,can_view_notes:true},
        counts:{total:727,online:1,seated:0,agents:2,admins:0},data_version:null,page_size:80}},
      getMembersWinLoss:async(_c,ids)=>{await wait(window.fx.figuresMs);return new Map(ids.map((id)=>[id,{net:0,fees:0,downline_fees:0}]))},
      exportRoster:async()=>[],getMembersWallets:async()=>new Map(),
    };
    export const mapRosterRow=(r)=>r;export const selectTextTwins=()=>'';export class MemberAccessDeniedError extends Error{};
    export default service;`,
};

let bundle: { js: string; css: string };
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {MemoryRouter,Route,Routes,useNavigate} from 'react-router-dom';
        import './src/styles/club-engine.css';
        import './src/styles/metallic-popups.css';
        import ClubMembersPage from './src/pages/ClubMembersPage';
        function Record(){const navigate=useNavigate();return <button onClick={()=>navigate(-1)}>Back To Players</button>}
        createRoot(document.getElementById('root')).render(
          <MemoryRouter initialEntries={['/clubs/kings-club/members']}><Routes>
            <Route path="/clubs/:clubId/members" element={<ClubMembersPage/>}/>
            <Route path="/clubs/:clubId/members/:userId" element={<Record/>}/>
          </Routes></MemoryRouter>);
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    outdir: 'out',
    jsx: 'automatic',
    format: 'iife',
    logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env': '{"MODE":"test","BASE_URL":"/","PROD":true,"DEV":false}',
    },
    loader: { '.webp': 'empty', '.png': 'empty', '.svg': 'empty', '.jpg': 'empty' },
    plugins: [
      {
        name: 'account-services',
        setup(builder) {
          builder.onResolve({ filter: /^\// }, ({ kind }) =>
            kind === 'url-token' ? { external: true } : undefined
          );
          for (const name of Object.keys(SERVICES))
            builder.onResolve({ filter: new RegExp(`/${name.split('/').at(-1)}$`) }, () => ({
              path: name,
              namespace: 'fixture',
            }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
            contents: SERVICES[path],
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  const text = (end: string) => result.outputFiles.find((f) => f.path.endsWith(end))!.text;
  bundle = { js: text('.js'), css: text('.css') };
});

interface Late {
  presenceMs: number;
  figuresMs: number;
  onlineAtRead: string[];
  onlineNow: string[];
  seatedAtRead: string[];
}
const SETTLED: Late = {
  presenceMs: 0,
  figuresMs: 0,
  onlineAtRead: [],
  onlineNow: [],
  seatedAtRead: [],
};

const cardHeights = (page: Page) =>
  page
    .locator('.member-row')
    .evaluateAll((rows) => rows.slice(0, 4).map((row) => row.getBoundingClientRect().height));

async function openRoster(page: Page) {
  await page.setViewportSize({ width: 1280, height: 720 });
  // Nothing but this page is served: no account, no network, no web font.
  await page.route('**/*', (route) => route.abort());
  await page.route('https://roster.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><style>*,*::before,*::after{box-sizing:border-box}body{margin:0}</style><style>${bundle.css}</style><div id="root"></div>`,
    })
  );
  await page.goto('https://roster.test/');
  await page.evaluate((fx) => Object.assign(window, { fx }), SETTLED);
  await page.addScriptTag({ content: bundle.js });
  await expect(page.locator('.member-row').first()).toBeVisible();
  await page.getByRole('combobox', { name: 'Sort Players' }).selectOption('name');
  await page.locator('.members-columns summary').click();
  await page.getByRole('checkbox', { name: 'Fees', exact: true }).uncheck();
  await page.locator('.members-columns summary').click();
  await expect(page.locator('.member-row').first()).toContainText('Player 0');
  await page.waitForTimeout(300);
}

/** Open a card from where the list stands, let the late answers differ from what
 * the roster read said, and come back. */
async function visitRecordAndReturn(page: Page, late: Partial<Late>) {
  await page.evaluate((fx) => Object.assign(window, { fx }), { ...SETTLED, ...late });
  // A keyboard-style activation: a pointer click may scroll the list first.
  await page
    .getByRole('button', { name: /^Open Player / })
    .nth(5)
    .evaluate((button: HTMLElement) => button.click());
  await page.getByRole('button', { name: 'Back To Players' }).click();
  await expect(page.locator('.member-row').first()).toBeVisible();
}

const scrollTop = (page: Page) =>
  page.locator('.members-viewport').evaluate((node) => node.scrollTop);

const LATE_ANSWERS: Array<[string, Partial<Late>]> = [
  // The exact production case: the roster read said seated, the seat watch says
  // online only. The first card loses 23px and the list used to settle at 425.
  ['a seated player turns out to be online', { seatedAtRead: ['p0'], onlineNow: ['p0'] }],
  ['players above come online', { onlineNow: ['p0', 'p1'] }],
  ['players above go offline', { onlineAtRead: ['p0', 'p1'] }],
];
for (const [name, late] of LATE_ANSWERS) {
  test(`the returned roster stays at the saved position when ${name}`, async ({ page }) => {
    await openRoster(page);
    await page.locator('.members-viewport').evaluate((node) => (node.scrollTop = 448));
    await visitRecordAndReturn(page, { presenceMs: 600, ...late });
    await expect.poll(() => scrollTop(page)).toBe(448);
    const before = await cardHeights(page);
    // The late answer must really change a card above, or this proves nothing.
    await expect.poll(async () => (await cardHeights(page)).join()).not.toBe(before.join());
    await page.waitForTimeout(200);
    expect(await scrollTop(page)).toBe(448);
  });
}

test('the browser keeps the list steady again once the reader scrolls it', async ({ page }) => {
  await openRoster(page);
  const viewport = page.locator('.members-viewport');
  const anchor = () => viewport.evaluate((node) => getComputedStyle(node).overflowAnchor);
  expect(await anchor()).toBe('auto');
  await viewport.evaluate((node) => (node.scrollTop = 448));
  await visitRecordAndReturn(page, {});
  await expect.poll(() => scrollTop(page)).toBe(448);
  expect(await anchor()).toBe('none');
  await viewport.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(448);
  await expect.poll(anchor).toBe('auto');
});
