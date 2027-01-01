/** The Player Management page bundled for a browser with only the services
 * that would reach an account replaced. One module so the browser spec and a
 * fast unit test build the same thing: a stand-in that misses a name the page
 * imports fails the build, and on 2026-12-31 that was found twice only after
 * eleven browser shards had gone red (setClubLiveFastRefresh, then
 * WATCH_CLOSED_MESSAGE). tests/unit/rosterReturnStandInsMatchClubMembersPage
 * now fails in seconds instead. */
import { build } from 'esbuild';

export const SERVICES: Record<string, string> = {
  'hooks/useAuthUser': `const actor={user:{id:'viewer-return'}};export const useAuthUser=()=>actor;`,
  'hooks/useMasterBusSubscription': `export const useMasterBusSubscriptions=()=>{};export const useMasterBusSubscription=()=>{};`,
  'hooks/useMasterBusChannel': `export const useMasterBusChannel=()=>{};`,
  'hooks/useMasterBusBroadcastChannel': `export const useMasterBusBroadcastChannel=()=>{};`,
  'components/common/Toast': `const toast={success(){},error(){},info(){}};export const useToast=()=>toast;`,
  'utils/errorReporter': `export const reportError=(e)=>console.error('REPORTED',e);
    export const reportWarning=()=>{};export const reportClientWarning=()=>{};export const captureClientError=()=>{};export const isClientErrorSinkEnabled=()=>false;`,
  'utils/slowLoadMonitor': `export const reportSlowLoadIfNeeded=()=>{};`,
  'hooks/usePlayerPreference': `import {useState} from 'react';export const usePlayerPreference=(_key,value)=>useState(value);`,
  'components/club/watchMemberTable': `export const WATCH_ERROR_MESSAGE='';export const WATCH_LEFT_MESSAGE='';export const WATCH_CLOSED_MESSAGE='';export const watchMemberTable=async()=>({status:'ok'});`,
  'utils/strictClubIdResolver': `export class ClubNotFoundError extends Error{};export const resolveClubUUIDStrict=async()=>'00000000-0000-0000-0000-000000000099';`,
  'lib/supabase': `const answer={data:null,error:null};
    const query=new Proxy({},{get:(_t,k)=>k==='then'?(ok)=>Promise.resolve(answer).then(ok):()=>query});
    export const supabase={from:()=>query,rpc:async()=>answer,auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},channel:()=>query,removeChannel(){}};
    export const getAuthUser=async()=>null;`,
  'lib/profilePresence': `export const PRESENCE_RECHECK_MS=60000;
    export const watchProfilePresence=(ids,cb)=>{const t=setTimeout(()=>cb(new Map(ids.map((id)=>[id,window.fx.onlineNow.includes(id)]))),window.fx.presenceMs);return()=>clearTimeout(t)};
    export const onlineNow=()=>false;export const useOnlineNow=()=>false;`,
  'lib/clubLiveSeats': `export const recheckClubLiveSeats=()=>{};
    export const watchClubLiveSeats=(_c,cb)=>{const t=setTimeout(()=>cb(new Map(),[]),window.fx.presenceMs);return()=>clearTimeout(t)};
    export const watchClubMemberLocations=()=>()=>{};
    export const setClubLiveFastRefresh=()=>{};
    export const LIVE_FAST_REFRESH_MS=15000;
    export const readClubRosterLive=async()=>({seats:[],locations:new Map(),showLocations:true});`,
  'services/ClubRosterService': `
    const wait=(ms)=>new Promise((r)=>setTimeout(r,ms));
    const rows=()=>Array.from({length:727},(_,i)=>{
      const agent=i===1||i===2;const id='p'+i;
      return {user_id:id,alias:'Player '+i,username:'Player '+i,role:agent?'super_agent':'player',player_number:String(1000000+i),
        upline_name:'KingFish',can_view_financials:true,can_view_notes:false,downline_total:0,total_fees:0,downline_fees:0,
        chip_balance:25,player_wallet:25,agent_wallet:null,is_online:window.fx.onlineAtRead.includes(id),is_seated:window.fx.seatedAtRead.includes(id),
        last_login:new Date(Date.UTC(2026,9,1)-i*6e4).toISOString(),joined_at:'2026-01-01T00:00:00Z',avatar_url:null}})
      .filter((row)=>!window.fx.gone.includes(row.user_id));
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

export async function buildRosterReturnBundle(): Promise<{ js: string; css: string }> {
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
  return { js: text('.js'), css: text('.css') };
}
