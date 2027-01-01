import { build } from 'esbuild';

/**
 * CLUB SETTINGS WITH ONLY THE SERVER REPLACED, for the two panels that move the club's own chips.
 * The page, both panels, their services and their sheets are the real ones. `?bank=` picks what the
 * club holds (fresh, waiting, empty) and `?spins=` the Spins wallet (off, on).
 * Nothing here may use a JS template literal inside a stub.
 */
const NONE = `export default()=>null;`;
let bundled;
export function clubBankFixture() {
  return (bundled ??= (async () => {
    const stubs = {
      useAuthUser: `const user={id:'owner'};export const useAuthUser=()=>({user});`,
      ClubWorkspaceContext: `const w={clubUUID:'d1000000-0000-4000-8000-000000000003',routeClubId:'fixture',canControlClub:true,loading:false,error:null};export const useClubWorkspace=()=>w;`,
      clubIdResolver: `export const resolveClubUUID=async()=>'d1000000-0000-4000-8000-000000000003';export const resolveClubIdFilter=(id)=>({column:'id',value:id});export const isUUID=()=>true;export const CLUB_UUID_MAP_KEY='x';export const clearClubUUIDCache=()=>{};export const readFormerSlugClubId=()=>null;export const resolveClubUUIDSync=()=>'d1000000-0000-4000-8000-000000000003';`,
      retryFetch: `export const retryFetch=(read)=>read();`,
      errorReporter: `export const reportError=()=>{};`,
      useUserStore: `const s={user:{id:'owner'}};export const useUserStore=(pick)=>pick?pick(s):s;useUserStore.getState=()=>s;`,
      clubPrivateDetails: `export const readClubPrivateDetails=async()=>({});`,
      Toast: `const say=(m)=>{(window.__said??=[]).push(m)};const t={success:say,error:say,info:say,warning:say};export const useToast=()=>t;`,
      MasterBus: `const c={on:()=>c,subscribe:()=>c};export const masterBus={emit(){},on:()=>()=>{},subscribe:()=>()=>{},subscribeDebounced:()=>()=>{},removeRegisteredChannel(){},getOrCreateChannel:()=>c,executeOptimistic:async(a,b,w)=>w()};`,
      BBJThresholdPanel: NONE,
      BBJMiniPanel: NONE,
      AuditLog: NONE,
      StatsExport: `export const StatsExport=()=>null;`,
      ClubHandCountPanel: NONE,
      ClubMinCashoutPanel: NONE,
      OperatorPromoHealthCard: `export default()=>null;export const OperatorPromoHealthCard=()=>null;`,
      supabase: `
        const at=new URLSearchParams(location.search);const bank=at.get('bank')||'fresh';let gone=bank==='empty';
        const club={id:'d1000000-0000-4000-8000-000000000003',owner_id:'owner',club_id:10001,name:'River Club',description:'',tagline:'',is_public:true,requires_approval:true,default_rake_percent:-1,rake_cap:-1,spins_enabled:false,union_id:null};
        const ok=(data)=>Promise.resolve({data,error:null});
        const rpc=(name,args)=>{
          if(name==='fn_club_bank_emptying_state')return ok(gone?{applies:true,reason:null,club_name:'River Club',bank:0,spins:0,jackpot:0,promo:0,insurance:0,total:0}
            :{applies:true,club_name:'River Club',reason:bank==='waiting'?'Players, Agents Or You Still Hold 1,250.00 Chips Here. Claim Them Back To The Club Bank First.':null,bank:99700,spins:200,jackpot:100,promo:0,insurance:0,total:100000});
          if(name==='fn_club_empties_its_bank'){if(args.p_confirm_name!=='River Club')return ok({success:false,error:'The Club Name Confirmation Does Not Match'});gone=true;return ok({success:true,chips_retired:100000});}
          return Promise.resolve({data:null,error:{message:'not in this fixture'}});};
        const from=(table)=>{const q={};for(const k of ['select','eq','in','order','limit','is','neq','gte','lte','update','insert'])q[k]=()=>q;
          q.maybeSingle=q.single=()=>ok(table==='clubs'?club:table==='club_members'?{role:'owner'}:{player_number:12345});q.then=(y)=>ok([]).then(y);return q;};
        export const supabase={rpc,from,auth:{getSession:async()=>({data:{session:{access_token:'x',user:{id:'owner'}}},error:null}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},channel:()=>{const c={on:()=>c,subscribe:()=>c};return c}};
        const on=at.get('spins')==='on';const pool={ok:true,owner_id:club.id,owner_kind:'club',is_active:on,activated_at:on?'2027-01-01T00:00:00Z':null,balance:on?1250.4:0,offered_max_stake:on?1:0,required_seed:on?200:0,seeded_amount:0,seed_source_wallet:null,seed_returned_amount:on?200:0,seed_repayable_in:0,seed_is_repayable:true,repay_floor:200,repay_trigger_at:250,next_instalment:0,collected_from_play:on?1810:0,total_drawn:on?560:0,spin_count:on?412:0,bonus_count:0};
        export const getAuthUser=async()=>({data:{user:{id:'owner'}},error:null});window.fetch=async()=>new Response(JSON.stringify({success:true,state:pool,ownerKind:'club',canManage:true}),{status:200,headers:{'Content-Type':'application/json'}});`,
    };
    const result = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import './src/styles/club-engine.css';import './src/styles/animations.css';import './src/styles/metallic-popups.css';import './src/styles/reducedMotion.css';
          import React from 'react';import {createRoot} from 'react-dom/client';import {MemoryRouter,Routes,Route} from 'react-router-dom';
          import ClubSettingsPage from './src/pages/ClubSettingsPage';
          createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/clubs/fixture/settings']}><Routes><Route path="/clubs/:clubId/settings" element={<ClubSettingsPage/>}/></Routes></MemoryRouter>);`,
      },
      bundle: true,
      jsx: 'automatic',
      write: false,
      outdir: '/tmp/club-bank-fixture',
      format: 'iife',
      define: { 'import.meta.env': '{"DEV":false,"BASE_URL":"/","VITE_NATIVE":"0"}' },
      external: [
        '/assets/*',
        '/fonts/*',
        '/images/*',
        '/game-card-icons/*',
        'https://*',
        '@capacitor/haptics',
      ],
      loader: { '.webp': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl' },
      plugins: [
        {
          name: 'only-the-server-is-local',
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) => {
              const name = args.path.split('/').pop();
              if (stubs[name]) return { path: name, namespace: 'fixture' };
            });
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
              contents: stubs[args.path],
              loader: 'js',
              resolveDir: process.cwd(),
            }));
          },
        },
      ],
      logLevel: 'silent',
    });
    return {
      javascript: result.outputFiles.find((f) => f.path.endsWith('.js')).text,
      css: result.outputFiles.find((f) => f.path.endsWith('.css')).text,
    };
  })());
}
