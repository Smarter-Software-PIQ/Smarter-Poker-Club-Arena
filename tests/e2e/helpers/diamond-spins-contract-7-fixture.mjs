import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

/**
 * WHEEL CONTRACT 7 ON THE SHIPPING PAGES, WITH ONLY THE DATABASE REPLACED.
 *
 * Every page, service, parser and hook here is the real one. The single stand-in
 * for the server is `supabase.rpc`, and it answers with receipts the contract 7
 * SQL functions really wrote (tests/fixtures/diamond-spins-contract-7.json),
 * re-addressed to the ticket and seed the page sent. So a page that cannot read
 * what the server says fails here, before the switch is ever flipped.
 *
 *   ?path=/clubs/fixture/wheel    where the router starts
 *   &cfg={"play":"mines"}         which recorded game the award plays out as
 *        "spin":"spin_crash"      which recorded receipt the next spin gets
 *        "loseStarts":2           starts the server ran and the browser never heard
 *        "refuse":"..."           the reason the server gives for a start
 *        "pool":"empty"           the state that promises no 50x
 *        "entry":25               the amount this browser remembers
 *        "split":[1000,500]       purchased and reward Diamonds the next spin uses (Ruling 27);
 *                                 the entry is their sum and the receipt says how its chips split
 *        "before27":true          with split: a server that still pays a mixed spin in one kind
 *        "contract":6             the owners' panel before the switch
 *        "proof":true             the commitment is the recorded one, so the receipt checks out
 *        "checked":true           with wayBack: the finished round says what the server checked
 *        "wayBack":"mines"        the release returned to contract 6: its own recorded
 *                                 answers, which carry no odds, and a spin that wins this game
 *
 * No request leaves the browser. Nothing here may use a JS template literal
 * inside a stub (they are handed to esbuild inside one).
 */
const NONE = `export default()=>null;`;
let bundled;
export function contract7Fixture() {
  return (bundled ??= (async () => {
    const recorded = readFileSync('tests/fixtures/diamond-spins-contract-7.json', 'utf8');
    const wayBack = readFileSync(
      'tests/fixtures/diamond-spins/contract-6-answers-without-odds.json',
      'utf8'
    );
    const stubs = {
      ClubArenaWelcomeModal: `export default()=>null;export const useClubArenaWelcome=()=>({isReady:false,showWelcome:false,acceptWelcome:()=>{}});`,
      CompleteProfileModal: `export default()=>null;export const useCompleteProfile=()=>({isReady:false,showProfileModal:false,profileStatus:'complete',finishProfile:()=>{}});`,
      DailyBonusEntry: NONE,
      ClubWorkspaceContext: `export const ClubWorkspaceProvider=({children})=>children;export const useClubWorkspace=()=>({routeClubId:'fixture'});`,
      NavigationTelemetry: NONE,
      ClubAnnouncementBanner: NONE,
      ArenaSectionRail: NONE,
      ClubOperationsRail: NONE,
      HamburgerMenu: NONE,
      ArenaWorkspaceHeader: `export default({title})=>title?null:null;`,
      useArenaClubName: `export const useArenaClubName=()=>'Fixture Club';`,
      DiamondSpinsOwnerTerms: NONE,
      DiamondGamesMoney: NONE,
      DiamondReplayService: `export const DiamondReplayService={list:async()=>[]};export const bonusReplayTitle=()=>'Diamond Plinko';`,
      useWalletStore: `const state={loadBalances:()=>{},loadDiamonds:()=>{}};export const useWalletStore=()=>state;useWalletStore.setState=()=>{};`,
      useHeaderDataStore: `const state={avatarUrl:null,isVipActive:false,notificationCount:0,unreadMessages:0,loadOnce:()=>{},clearUnreadNotifications:()=>{},clearUnreadMessages:()=>{}};export const useHeaderDataStore=()=>state;`,
      useMasterBusSubscription: `export const useMasterBusSubscription=()=>{};`,
      MasterBus: `export const masterBus={emit:()=>{},on:()=>()=>{},subscribe:()=>()=>{}};`,
      avatarGenerator: `export const sizedStorageUrl=(url)=>url;export const getAvatarWithFallback=()=>'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#0b3f86"/><circle cx="12" cy="9" r="4" fill="#bfe3ff"/><path d="M4 21a8 7 0 0 1 16 0z" fill="#bfe3ff"/></svg>');`,
      Toast: `const say=(kind)=>(message)=>{window.__c7.toasts.push(kind+': '+message)};const t={success:say('success'),error:say('error'),info:say('info'),warning:say('warning')};export const useToast=()=>t;`,
      useAuthUser: `const user={id:'local-journey-player'};export const useAuthUser=()=>({user});`,
      clubIdResolver: `export const resolveClubUUID=async()=>'d1000000-0000-4000-8000-000000000003';`,
      errorReporter: `export const reportError=(e,at)=>{window.__c7.errors.push(at+': '+(e&&e.message))};`,
      HapticService: `export const triggerHaptic=()=>{};`,
      DiamondSceneRecorder: `export const installDiamondSceneRecorder=()=>{};`,
      SoundService: `export const soundService=new Proxy({},{get:()=>()=>{}});export const haptic=new Proxy({},{get:()=>()=>{}});export const PLINKO_PEG_GAP_MS=30;`,
      UnplayedGameService: `export const UNPLAYED_NOTICE_DOOR=null;export const parseUnplayedSettlements=(v)=>v;export const unplayedGameTitle=()=>'';export const unplayedPaid=()=>({amount:'',unit:''});export const unplayedNoticeCopy=()=>'';export const UnplayedGameService={unseen:async()=>[],acknowledge:async()=>{}};`,
      supabase: `
        const fx=${recorded};
        const copy=(v)=>JSON.parse(JSON.stringify(v));
        const params=new URLSearchParams(location.search);
        let cfg={};try{cfg=JSON.parse(params.get('cfg')||'{}')}catch(e){}
        const s=window.__c7={cfg,toasts:[],errors:[],calls:{},sent:[],opened:0,award:cfg.play?copy(fx['quote_'+cfg.play].award):null,receipt:null,spun:null,
          loseStarts:cfg.loseStarts||0,refuse:cfg.refuse||null,loseCommits:cfg.loseCommits||0,cap:150,ticket:0};
        const HASH='a'.repeat(64);const SEALED=()=>cfg.proof?fx[cfg.spin].fairness.server_seed_hash:HASH;if(cfg.entry)sessionStorage.setItem('wheel-entry:local-journey-player:d1000000-0000-4000-8000-000000000003',String(cfg.entry));
        const mix=cfg.split?{p:cfg.split[0],r:cfg.split[1],n:cfg.split[0]+cfg.split[1]}:null;
        if(mix)sessionStorage.setItem('wheel-entry:local-journey-player:d1000000-0000-4000-8000-000000000003',String(mix.n));
        const splitOf=(prize)=>{const c=Math.round(prize*100);const r=mix.p?Math.ceil(c*mix.r/mix.n):c;return {purchased_used:mix.p,reward_used:mix.r,prize,regular:(c-r)/100,restricted:r/100}};
        const ready=copy(fx[cfg.pool==='empty'?'state_empty':'state_full']);
        ready.player={...ready.player,diamonds:12500,spendable:12500,member_chips:245.5,spins_today:3,diamonds_today:300};ready.max_entry=ready.max_funded_entry=12500;ready.welcome={...ready.welcome,available:false,eligible:false};
        const seal=(raw,a)=>{const r=copy(raw);const f=r.game==='crash'?r.fairness:r;
          f.commit_id=a.p_commit_id;f.client_seed=a.p_client_seed;f.server_seed_hash=HASH;
          if(r.proof){r.proof.client_seed=a.p_client_seed;r.proof.server_seed_hash=HASH}
          return r;};
        const state=(entry)=>{const n=copy(ready);const k=entry/100;
          for(const t of [n.segments,n.upgrade_segments]) for(const g of t){g.amount=g.kind==='chips'?entry*g.multiplier/100:g.amount*k;g.value_chips=g.value_chips*k}
          n.config.spin_price_diamonds=entry;n.config.spin_price_chips=entry/100;
          n.pending_awards=s.award&&!s.receipt?[{id:s.award.id,game:s.award.game,base_diamonds:s.award.base_diamonds,entry_diamonds:s.award.entry_diamonds,boost_multiplier:s.award.boost_multiplier,won_order:1}]:[];
          return n;};
        const day=(back)=>new Date(Date.UTC(2026,11,23-back)).toISOString().slice(0,10);
        const shares={wheel:0.583957,plinko:0.104118,crash:0.103883,crossing:0.104099,mines:0.103943};
        const returns=(days)=>{const rows=[];
          for(let d=0;d<Math.min(days,14);d++) for(const [book,scale] of [['paid',1],['free',0.12],['horse',0.4]]) Object.entries(shares).forEach(([component,share],i)=>{
            const collected=Math.round(2600*scale*share*(1+0.25*Math.sin(d*1.7+i))*100)/100;
            const back=0.93+0.21*Math.sin(d*2.3+i*1.9)*(component==='wheel'?0.25:1);
            rows.push({day:day(d),book,component,collected,paid:Math.round(collected*back*100)/100,extra:component==='wheel'?0:Math.round(collected*4)/100,rounds:Math.round((component==='wheel'?410:44)*scale)})});
          return {ok:true,today:day(0),days,contract_version:cfg.contract||7,rows,horse_daily_chip_cap:s.cap,free_budget_chips:500,free_budget_days:30,
            pool:Object.keys(shares).map((component,i)=>({component,collected:3700+i*90,paid:3500+i*60,owed:12,top_ups_paid:component==='wheel'?0:160+i*14,surplus:component==='wheel'?188:188+i*30,rounds:600}))};};
        const answers={
          fn_wheel_state_v2:(a)=>state(a.p_entry_diamonds),
          fn_wheel_welcome_state:()=>({...fx.welcome,available:false,reason:'used',used:true}),
          fn_wheel_daily_bonus_state:()=>({...fx.daily,available:false,ticket_count:0}),
          fn_wheel_commit:()=>({ok:true,commit_id:'d1000000-0000-4000-8000-0000000001'+(10+(++s.ticket)),server_seed_hash:SEALED(),expires_at:''}),
          fn_wheel_spin_v7:(a)=>{const r=copy(fx[cfg.spin||'spin_crash']);Object.assign(r.fairness,{commit_id:a.p_commit_id,client_seed:a.p_client_seed,server_seed_hash:SEALED()});
            r.balances={diamonds:12400,member_chips:r.outcome.kind==='chips'?246.5:245.5};
            if(mix){const k=mix.n/100;for(const g of [...(r.segments||[]),r.outcome]){g.amount=g.amount*k;g.value_chips=g.value_chips*k}
              Object.assign(r,{entry_value_diamonds:mix.n,player_cost_diamonds:mix.n,spin_price_diamonds:mix.n,minimum_payout_chips:mix.n/200,purchased_diamonds_used:mix.p,free_diamonds_used:mix.r,payout_unrestricted:cfg.before27?mix.p>mix.r:mix.r===0});
              if(r.outcome.kind==='chips'&&!cfg.before27)r.prize_split=splitOf(r.outcome.value_chips)}
            if(r.bonus){s.award=copy(fx['quote_'+(cfg.spin||'spin_crash').slice(5)].award);s.receipt=null} s.spun=r;return r;},
          fn_ca_my_diamond_spin_funding_preview:()=>mix?{total_diamonds:12500,purchased_available:mix.p,purchased_diamonds:mix.p,free_diamonds:12500-mix.p,entry_diamonds:mix.n,purchased_used:mix.p,free_used:mix.r,payout_unrestricted:cfg.before27?mix.p>mix.r:mix.r===0,...(cfg.before27?{}:{splits_by_share:true})}:null,
          fn_wheel_history:()=>s.spun?[s.spun]:[],
          fn_diamond_game_commit:()=>{if(s.loseCommits>0){s.loseCommits--;return null} return {ok:true,commit_id:'c0ffee00-0000-4000-8000-0000000001'+(10+(++s.ticket)),server_seed_hash:HASH,expires_at:''}},
          fn_wheel_bonus_state:()=>{const v=copy(fx['quote_'+s.play]);if(s.receipt){v.award.status='redeemed';v.award.result=copy(s.receipt);v.game_state=null}return v;},
          fn_wheel_bonus_start:(a)=>{if(s.refuse&&!s.receipt)return {ok:false,error:s.refuse};
            if(!s.receipt){s.receipt=seal(fx['play_'+s.play],a);s.opened++} if(s.loseStarts>0){s.loseStarts--;return null} return copy(s.receipt);},
          fn_wheel_plinko_progress:()=>({ok:true,active:false}),
          fn_wheel_plinko_begin:(a)=>{s.batch=a;s.opened++;const all=a.p_all;const r=plinko(all?1e9:1);return r;},
          fn_wheel_plinko_release:(a)=>plinko(a.p_all?1e9:s.released+1),
          fn_diamond_game_state:(a)=>copy(fx['game_state_'+(a.p_game==='plinko'?'plinko':'crash')]),
          fn_choice_state:(a)=>copy(fx['choice_state_'+a.p_game]),
          fn_diamond_game_floor:()=>({...copy(fx.floor),wins:floor(),top_week:floor().sort((x,y)=>y.value_chips-x.value_chips)}),
          fn_diamond_spin_returns:(a)=>returns(a.p_days),
          fn_diamond_spins_set_horse_cap:(a)=>{s.cap=a.p_chips;return {ok:true,horse_daily_chip_cap:a.p_chips}},
          fn_wheel_metrics:()=>({ok:true,configured:true,host_id:ready.host_id,host_kind:'club',cover_chips:9400,promo_chips:5400,bank_chips:4000,owner_diamonds:88000,exposure_chips:0,exposure_headroom_chips:900,house_take_lifetime_chips:310,lock_rate:0,invariant_ok:true,intake_chips:21400,windows:[{window:'24h',spins:410,intake_chips:2600,paid_chips:2470,constrained:0,drift:false}],
            config:{enabled:true,spin_price_diamonds:100,segment_version:7,exposure_allowance_chips:500,diamond_seed:2500,purchased_only:false,allow_fixture_accounts:false,max_spins_per_player_per_day:200,min_seconds_between_spins:3,welcome_spin_enabled:true,welcome_budget_chips:500,welcome_budget_period_days:30,updated_at:''},pool:{spins:4100,intake_diamonds:2140000,chips_paid:20300,diamond_float:2500,diamonds_paid:9000,constrained_spins:0,welcome_chips_paid:40,welcome_spins:31,mint_carry:0}}),
        };
        const at=(m)=>new Date(Date.now()-m*60000).toISOString();
        const win=(name,game,chips,cents,m,mine)=>({at:at(m),game,kind:'chips',mine:!!mine,name,amount:chips,avatar:null,value_chips:chips,multiplier_cents:cents});
        const floor=()=>[win('RiverRat','plinko',45,4500,2),win('You','mines',7,700,6,true),win('AceHigh','crossing',1.56,156,9),win('Blue Chip','crash',31.4,3140,14),win('Marlowe','wheel',5,null,20),win('Tess','crash',1.75,175,31)];
        const plinko=(n)=>{const a=s.batch;const source=fx['play_'+s.play];const count=s.award.base_diamonds/a.p_denom;const m=fx['quote_'+s.play].game_state.tables[0].multipliers_cents;
          const paths=[255,511,1023,33033,28558,7,54891,18409,65535>>4,50288];
          const drops=Array.from({length:Math.min(count,n)},(_,index)=>{const path_bits=paths[index%paths.length];let slot=0;for(let r=0;r<16;r++)slot+=(path_bits>>r)&1;return {index,path_bits,slot,multiplier_cents:m[slot],payout_chips:Math.floor(a.p_denom*m[slot]/100)/100}});
          const paid=Math.round(drops.reduce((t,d)=>t+d.payout_chips*100,0))/100;s.released=drops.length;const complete=drops.length===count;
          const owed=complete?Math.max(paid,s.award.base_diamonds*0.015):paid;
          const r={...seal(source,a),drops,multipliers_cents:m,diamonds_per_drop:a.p_denom,drop_count:count,total_count:count,released_count:drops.length,complete,active:!complete,payout_chips:owed,released_chips:owed,operation_chips:0,guarantee_top_up_chips:Math.round((owed-paid)*100)/100};
          r.award_id=s.award.id;if(!complete)delete r.server_seed;else s.receipt=r;return r;};
        if(cfg.wayBack){
          const six=${wayBack};const g=six['game-'+cfg.wayBack];let round=null;s.award=null;
          const mine=(r)=>{const c=copy(r);c.commit_id=round.commit_id;c.client_seed=round.client_seed;c.server_seed_hash=HASH;
            if(c.proof){c.proof.client_seed=round.client_seed;c.proof.server_seed_hash=HASH;if(cfg.checked)c.proof.checked=true}s.last=c;if(c.status!=='open')s.receipt=c;return copy(c)};
          Object.assign(answers,{
            fn_wheel_state_v2:()=>({...copy(six.state),pending_awards:s.award&&!s.receipt?[copy(g.spin.bonus)]:[],welcome:{...six.state.welcome,available:false,eligible:false}}),
            fn_wheel_spin_v6:(a)=>{const r=copy(g.spin);Object.assign(r.fairness,{commit_id:a.p_commit_id,client_seed:a.p_client_seed,server_seed_hash:HASH});
              s.award=copy(g.quote.award);s.spun=r;return copy(r)},
            fn_wheel_bonus_state:()=>{const v=copy(g.quote);if(s.receipt){v.award.status='redeemed';v.award.result=copy(s.receipt);v.game_state=null}else if(s.last)v.game_state.open_round=copy(s.last);return v},
            fn_wheel_bonus_start:(a)=>{if(!round){round={commit_id:a.p_commit_id,client_seed:a.p_client_seed};s.opened++}return mine(g.start)},
            fn_choice_act:(a)=>mine(a.p_action==='cashout'?g.end:{...g.move,picked:[a.p_cell]}),
          });
        }
        s.play=cfg.play||(cfg.spin||'spin_crash').slice(5);
        export const supabase={rpc:async(name,args)=>{s.calls[name]=(s.calls[name]||0)+1;s.sent.push(name);
            const f=answers[name];if(!f)return {data:null,error:{message:'fixture has no '+name}};
            const data=f(args||{});return data===null?{data:null,error:{message:'Failed to fetch'}}:{data,error:null};},
          from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:null})})})}),
          channel:()=>({on:()=>({subscribe:()=>({})}),subscribe:()=>({})}),removeChannel:()=>{}};`,
    };
    const result = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
      import './src/styles/club-engine.css';import './src/styles/animations.css';import './src/styles/metallic-popups.css';import './src/styles/reducedMotion.css';
      import React from 'react';import {createRoot} from 'react-dom/client';import {MemoryRouter,Routes,Route,useLocation,useNavigate} from 'react-router-dom';
      import DiamondWheelPage from './src/pages/DiamondWheelPage';
      import DiamondGamesPage from './src/pages/DiamondGamesPage';
      import DiamondCrashPage from './src/pages/DiamondCrashPage';
      import DiamondPlinkoPage from './src/pages/DiamondPlinkoPage';
      import DiamondChoicePage from './src/pages/DiamondChoicePage';
      import ClubWheelOperationsPage from './src/pages/club/ClubWheelOperationsPage';
      import AppLayout from './src/components/layouts/AppLayout';
      const start = new URLSearchParams(location.search).get('path') || '/clubs/fixture/wheel';
      function Where(){const at=useLocation();const go=useNavigate();document.documentElement.dataset.route=at.pathname;window.__leave=(to)=>go(to);return null;}
      createRoot(document.getElementById('root')).render(
        <MemoryRouter initialEntries={[start]}>
          <Where/>
          <Routes><Route element={<AppLayout/>}>
            <Route path="/clubs/:clubId/wheel" element={<DiamondWheelPage/>}/>
            <Route path="/clubs/:clubId/diamond-games" element={<DiamondGamesPage/>}/>
            <Route path="/clubs/:clubId/crash" element={<DiamondCrashPage/>}/>
            <Route path="/clubs/:clubId/plinko" element={<DiamondPlinkoPage/>}/>
            <Route path="/clubs/:clubId/crossing" element={<DiamondChoicePage game="crossing"/>}/>
            <Route path="/clubs/:clubId/mines" element={<DiamondChoicePage game="mines"/>}/>
            <Route path="/clubs/:clubId/wheel-operations" element={<ClubWheelOperationsPage/>}/>
            <Route path="*" element={<h1>Another Page</h1>}/>
          </Route></Routes>
        </MemoryRouter>);
    `,
      },
      bundle: true,
      jsx: 'automatic',
      write: false,
      outdir: '/tmp/diamond-spins-contract-7-fixture',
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
          name: 'only-the-database-is-local',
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
