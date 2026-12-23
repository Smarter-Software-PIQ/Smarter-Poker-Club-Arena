import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

/**
 * THE WHOLE DIAMOND SPINS JOURNEY, ON THE REAL PAGES, WITH A LOCAL SERVER.
 *
 * Owner rulings, 2026-12-22: a won game is played before the player leaves the
 * page, and a game that fails silently mends itself. Those are properties of
 * the journey, not of one page: the wheel holds the won game, Play Game opens
 * it, the game page holds through the start, a lost answer is replayed without
 * a second round, and the receipt takes the player back.
 *
 * This mounts the five shipping pages (the wheel, the lobby, Plinko, Crash,
 * Donkey Cross and Mines) in one router inside AppLayout, exactly as App.tsx
 * routes them, against `spinsServer`: a small in-page stand-in for the
 * database functions. It keeps a won award, opens a round at most once for a
 * ticket (so a replay is answered by the round the first send opened, the way
 * fn_wheel_bonus_start answers one), and can lose answers on request:
 *
 *   ?path=/clubs/fixture/wheel   where the router starts
 *   &cfg={...}                   pending: the game the wheel has awarded
 *                                failStart / failAct / failSettle: how many
 *                                  answers to lose (the server acts, the
 *                                  browser never hears)
 *                                frozen: the platform is in its break
 *                                settlements: 24-hour rule rows to announce
 *
 * `window.__spins` is that server, so a spec can read what it did
 * (`calls.roundsOpened`) and change it while the page is open.
 * `window.__leave(to)` is a way out from outside the page: the router
 * navigation a footer door or a deep link makes.
 *
 * No request leaves the browser: every wallet and server boundary is a local
 * module. Nothing in the stub sources may use a JS template literal (they are
 * passed to esbuild inside one).
 */
let bundled;
export function diamondSpinsJourneyFixture() {
  return (bundled ??= (async () => {
    const wheelRecords = JSON.parse(
      readFileSync('tests/fixtures/diamond-spins/wheel-v3-postgres-receipts.json', 'utf8')
    ).records;
    const wheelReceipts = wheelRecords.filter((r) => r.kind === 'wheel').map((r) => r.value);
    const chipReceipt = wheelReceipts.find((r) => r.outcome.kind === 'chips');
    const upgrade = wheelReceipts.find((r) => r.secondary);
    const choiceReceipts = JSON.parse(
      readFileSync('tests/fixtures/diamond-spins/local-postgres-receipts.json', 'utf8')
    ).receipts;
    const stubs = {
      // ── The local server every boundary below talks to ─────────────────
      spinsServer: `
        const params=new URLSearchParams(location.search);
        let cfg={};try{cfg=JSON.parse(params.get('cfg')||'{}')}catch(e){}
        const listeners=new Set();
        const AWARD='a0a0a0a0-0000-4000-8000-000000000001';
        export const server={
          cfg, club:'club-fixture-0000-4000-8000-000000000001', awardId:AWARD,
          award: cfg.pending?{id:AWARD,game:cfg.pending,base_diamonds:100,boost_multiplier:1,entry_diamonds:100,won_order:1}:null,
          spent:false, frozen:!!cfg.frozen,
          failStart:cfg.failStart||0, failAct:cfg.failAct||0, failSettle:cfg.failSettle||0,
          settlements:cfg.settlements||[],
          calls:{start:0,roundsOpened:0,act:0,settle:0,release:0,toasts:[]},
          rounds:new Map(), version:0,
          emit(){this.version++;listeners.forEach((l)=>l())},
          subscribe(l){listeners.add(l);return ()=>listeners.delete(l)},
          /** The server acted; the answer is lost on the way back. */
          lost(kind){if(this[kind]>0){this[kind]--;return true}return false},
          finish(){this.spent=true;this.emit()},
        };
        window.__spins=server;`,
      // ── The shell around the page ──────────────────────────────────────
      ClubArenaWelcomeModal: `export default()=>null;`,
      useClubArenaWelcome: `export const useClubArenaWelcome=()=>({isReady:false,showWelcome:false,acceptWelcome:()=>{}});`,
      CompleteProfileModal: `export default()=>null;export const useCompleteProfile=()=>({isReady:false,showProfileModal:false,profileStatus:'complete',finishProfile:()=>{}});`,
      DailyBonusEntry: `export default()=>null;`,
      ClubWorkspaceContext: `export const ClubWorkspaceProvider=({children})=>children;export const useClubWorkspace=()=>({routeClubId:'fixture'});`,
      NavigationTelemetry: `export default()=>null;`,
      ClubAnnouncementBanner: `export default()=>null;`,
      ArenaSectionRail: `export default()=>null;`,
      ClubOperationsRail: `export default()=>null;`,
      HamburgerMenu: `export default()=>null;`,
      FloorFeed: `export default()=>null;export const BiggestWins=()=>null;`,
      DiamondReplayService: `export const DiamondReplayService={list:async()=>[]}; export const bonusReplayTitle=()=> 'Diamond Plinko';`,
      useWalletStore: `const state={loadBalances:()=>{},loadDiamonds:()=>{}};export const useWalletStore=()=>state;useWalletStore.setState=()=>{};`,
      useHeaderDataStore: `const state={avatarUrl:null,isVipActive:false,notificationCount:0,unreadMessages:0,loadOnce:()=>{},clearUnreadNotifications:()=>{},clearUnreadMessages:()=>{}};export const useHeaderDataStore=()=>state;`,
      useMasterBusSubscription: `export const useMasterBusSubscription=()=>{};`,
      MasterBus: `export const masterBus={emit:()=>{},on:()=>()=>{},subscribe:()=>()=>{}};`,
      avatarGenerator: `export const sizedStorageUrl=(url)=>url;export const getAvatarWithFallback=(url)=>url;`,
      Toast: `import {server} from 'spinsServer';const say=(kind)=>(message)=>{server.calls.toasts.push(kind+': '+message)};const t={success:say('success'),error:say('error'),info:say('info'),warning:say('warning')};export const useToast=()=>t;`,
      useAuthUser: `export const useAuthUser=()=>({user:{id:'local-journey-player'}});`,
      clubIdResolver: `import {server} from 'spinsServer';export const resolveClubUUID=async()=>server.club;`,
      errorReporter: `export const reportError=()=>{};`,
      HapticService: `export const triggerHaptic=()=>{};`,
      DiamondSceneRecorder: `export const installDiamondSceneRecorder=()=>{};`,
      SoundService: `export const soundService=new Proxy({},{get:()=>()=>{}});export const haptic=new Proxy({},{get:()=>()=>{}});export const PLINKO_PEG_GAP_MS=30;`,
      useGameFloor: `const refresh=()=>{};export const useGameFloor=()=>({floor:null,refresh});`,
      // The ticket every game deals before Start, a new one each time; nothing else answers.
      supabase: `let dealt=0;export const supabase={rpc:async(name)=>name==='fn_diamond_game_commit'?({data:{ok:true,commit_id:'c0ffee00-0000-4000-8000-0000000001'+String(10+(++dealt)),server_seed_hash:'a'.repeat(64)},error:null}):({data:null,error:{message:'fixture'}}),from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:null})})})}),channel:()=>({on:()=>({subscribe:()=>({})}),subscribe:()=>({})}),removeChannel:()=>{}};`,
      diamondBonusRecovery: `export class PriorBonusPending extends Error{};export const pendingBonus=()=>null;export const rememberBonus=()=>{};export const clearPendingBonus=()=>{};`,
      // The 24-hour rule's notices: whatever the spec seeded, and nothing else.
      UnplayedGameService: `import {server} from 'spinsServer';
        import {DIAMOND_GAME_TITLES} from './src/utils/diamondGameTitles';import {gameChips} from './src/utils/bonusGameBudget';
        export const UNPLAYED_NOTICE_DOOR=null;
        export const parseUnplayedSettlements=(value)=>value;
        export const unplayedGameTitle=(game)=>game==='cards'?'Diamond Cards':DIAMOND_GAME_TITLES[game];
        export const unplayedPaid=(n)=>n.paidDiamonds>0&&n.paidChips===0?{amount:n.paidDiamonds.toLocaleString(),unit:'Diamonds'}:{amount:gameChips(n.paidChips),unit:'Chips'};
        export const unplayedNoticeCopy=(n)=>'Your '+(n.outcome==='paid'?'Unplayed ':'Unfinished ')+unplayedGameTitle(n.game);
        export const UnplayedGameService={unseen:async()=>server.settlements,acknowledge:async()=>{server.settlements=[]}};`,
      // ── The wheel ──────────────────────────────────────────────────────
      DiamondWheelService: `import {server} from 'spinsServer';
        const base=${JSON.stringify({
          ok: true,
          contract_version: 4,
          available: true,
          segments: chipReceipt.segments,
          upgrade_segments: upgrade.secondary.segments,
          config: { spin_price_diamonds: 100, max_spins_per_player_per_day: 200 },
          player: {
            diamonds: 12500,
            member_chips: 245.5,
            spendable: 12500,
            is_member: true,
            spins_today: 3,
            diamonds_today: 300,
            seconds_until_next: 0,
          },
        })};
        export class WheelReceiptUnverified extends Error{};
        export const CARD_NOT_PICKED='That Card Could Not Be Turned Over';
        export const parseWheelSpinReceipt=()=>{throw Error('This Fixture Does Not Spin')};
        export const readWheelPendingCard=()=>null;
        export const saveWheelPendingCard=()=>{};
        export const clearWheelPendingCard=()=>{};
        const wheel=(entry)=>({...base,frozen:server.frozen,config:{...base.config,spin_price_diamonds:entry||100},min_entry:1,max_entry:base.player.spendable,
          pending_awards:server.award&&!server.spent?[server.award]:[],pending_cards:[]});
        export default {
          getState:async()=>wheel(100),
          getStateV2:async(_club,entry)=>wheel(entry),
          welcomeState:async()=>({ok:true,available:false,enabled:false}),
          dailyBonusState:async()=>({available:false,ticket_count:0}), history:async()=>[],
          commit:async()=>({ok:true,commit_id:'d1000000-0000-4000-8000-000000000001',server_seed_hash:'a'.repeat(64)}),
          pickCard:async()=>{throw Error('This Fixture Does Not Spin')},
          spinV2:async()=>{throw Error('This Fixture Does Not Spin')}};`,
      // ── The award the wheel hands the game ─────────────────────────────
      useEarnedBonus: `
        import {useSyncExternalStore} from 'react';
        import {plinkoBudget} from './src/utils/bonusGameBudget';
        import {server} from 'spinsServer';
        import {gameStateFor} from 'DiamondGamesService';
        import {choiceStateFor} from 'DiamondChoiceService';
        const quote={guarantee:'standard',minimumPayoutChips:0.5,mode:null,plinkoTable:4,payoutVersion:4,paidDiamonds:100,cashoutFloorCents:111};
        const refresh=async()=>{server.emit()};
        const consume=()=>{server.finish()};
        export const useEarnedBonus=(club,game,preference)=>{
          useSyncExternalStore((l)=>server.subscribe(l),()=>server.version);
          const mine=server.award&&server.award.game===game&&!server.spent;
          const award=mine?{id:server.awardId,entryDiamonds:100,boostMultiplier:1}:null;
          const own=preference.award&&preference.award.id===server.awardId;
          const budget=award?plinkoBudget({base:100,doubled:false,denomination:own?preference.denomination:null,award}):preference;
          const gameState=game==='mines'||game==='crossing'?choiceStateFor(game):gameStateFor(game);
          return {budget,award,required:true,ready:!!award,refresh,consume,
            gameState:award?gameState:null,quote:award?quote:null,recoveredResult:null,error:null,loading:false,failures:0,requested:true};
        };`,
      WheelBonusEntryService: `export const WheelBonusEntryService={state:async()=>null};export const bonusEntryKey=()=>'fixture';`,
      // ── The money boundary: one round for a ticket, however often it is sent ──
      DiamondBonusService: `import {server} from 'spinsServer';
        import {PLINKO_TABLES} from './src/utils/diamondBonusPayout';
        import {openFixtureCrash} from 'DiamondGamesService';
        import {openFixtureChoice} from 'DiamondChoiceService';
        export class BonusRefusal extends Error{constructor(m,gone){super(m);this.ticketGone=!!gone}};
        export class BonusUnreadable extends Error{constructor(c,final){super('The Bonus Response Could Not Be Verified');this.final=final}};
        export const BONUS_SAVED='Your Round Is Saved';
        export const parsePlinkoBonus=(value)=>value;export const parsePlinkoProgress=(value)=>value;
        let entry=null, released=0;
        const plinko=(all)=>{
          const each=entry.budget.denomination, count=entry.budget.base/each;
          released=all?count:Math.min(count,released+1);
          const paid=Math.round(released*52*each)/10000;
          return {ok:true,game:'plinko',id:'beef0000-0000-4000-8000-000000000001',
            club_id:entry.clubId,award_id:entry.budget.award.id,commit_id:entry.commitId,
            server_seed_hash:entry.serverSeedHash,client_seed:entry.seed,nonce:1,diamonds_per_chip:100,diamonds_per_drop:each,
            table_version:4,multipliers_cents:PLINKO_TABLES[4].multipliersCents,bet_diamonds:entry.budget.base,
            total_count:count,released_count:released,released_chips:paid,payout_chips:paid,complete:released===count,
            bonus:{base_diamonds:entry.budget.base,entry_diamonds:entry.budget.base,added_diamonds:0,total_diamonds:entry.budget.base,boost_multiplier:1},
            drops:Array.from({length:released},(_,index)=>({index,path_bits:255,slot:8,payout_chips:Math.round(52*each)/10000,multiplier_cents:52}))};
        };
        const open=(input)=>{
          if(input.game==='plinko'){entry=input;released=0;return plinko(!!(input.plinkoRelease&&input.plinkoRelease.all))}
          if(input.game==='crash') return openFixtureCrash(input);
          return openFixtureChoice(input);
        };
        export const DiamondBonusService={plinkoProgress:async()=>null,
          start:async(input)=>{
            server.calls.start++;
            // The same ticket is answered by the round its first send opened.
            if(!server.rounds.has(input.commitId)){server.rounds.set(input.commitId,open(input));server.calls.roundsOpened++}
            if(server.lost('failStart')) throw new Error('Failed to fetch');
            return server.rounds.get(input.commitId);
          },
          releasePlinko:async(id,key,all)=>{
            server.calls.release++;
            if(!entry||id!==entry.budget.award.id) throw new Error('Unknown Fixture Award');
            return plinko(all);
          }};`,
      DiamondGamesService: `import {server} from 'spinsServer';
        import {PLINKO_TABLES} from './src/utils/diamondBonusPayout';
        const club=server.club;
        const openRound=(input)=>({ok:true,replayed:false,resumed:false,round_id:'round-fixture-0000-4000-8000-000000000001',
          club_id:club,host_id:club,award_id:server.awardId,status:'open',bet_diamonds:100,bet_chips:1,minimum_payout_chips:0.5,
          payout_version:4,cashout_floor_cents:111,crash_floor_cents:110,diamonds_per_chip:100,cap_cents:2500,
          growth_k:0.1,auto_cashout_cents:null,started_at:new Date().toISOString(),
          server_now:new Date().toISOString(),elapsed_ms:0,multiplier_now_cents:100,outcome:null,
          bonus:{id:server.awardId,base_diamonds:100,entry_diamonds:100,added_diamonds:0,total_diamonds:100,boost_multiplier:1},
          fairness:{commit_id:input.commitId,server_seed_hash:input.serverSeedHash,client_seed:input.seed,nonce:1},
          balances:{diamonds:12500,member_chips:245.5},pool:{chips_paid:null},created_at:new Date().toISOString()});
        let round=null;
        export const openFixtureCrash=(input)=>round=openRound(input);
        const table=PLINKO_TABLES[4];
        export const gameStateFor=(game)=>({ok:true,available:true,game,host_id:club,host_kind:'club',club_id:club,
          config:{diamonds_per_chip:100,min_bet_diamonds:25,max_bet_diamonds:2500,exposure_allowance_chips:0,
            cap_fraction:1,max_multiplier_cents:2500,growth_k:0.1,purchased_only:false,
            max_rounds_per_player_per_day:200,min_seconds_between_rounds:0,spec_rtp:0.96,house_share:0},
          bets:[{bet_diamonds:100,bet_chips:1,cap_cents:2500,playable:true}],
          tables:[{version:4,name:table.name,rows:16,multipliers_cents:table.multipliersCents,
            max_multiplier_cents:2000,spec_rtp:0.96,sd_chips:1,hit_rate:1,note:''}],
          open_round:round&&round.status==='open'?round:null,
          player:{diamonds:12500,purchased_available:12500,spendable:12500,rounds_today:3,
            diamonds_today:300,seconds_until_next:0,is_member:true,member_chips:245.5},
          frozen:server.frozen});
        export const normaliseCrash=(value)=>value;
        const DiamondGamesService={
          getState:async(_club,game)=>gameStateFor(game),
          entry:async()=>({ok:true,bust_prompt:false,member_chips:245.5,diamonds:12500}),
          commit:async()=>({ok:true,commit_id:'c0ffee00-0000-4000-8000-00000000000'+(1+server.rounds.size),server_seed_hash:'a'.repeat(64),expires_at:''}),
          crashTerminalReceipt:async()=>null,
          crashSettle:async(roundId,cashout)=>{
            server.calls.settle++;
            if(!round||roundId!==round.round_id) throw new Error('Unknown Fixture Round');
            if(cashout && round.status==='open'){
              const now=new Date().toISOString();
              const cents=Math.max(111,Math.round(100*Math.exp(round.growth_k*(Date.now()-Date.parse(round.started_at))/1000)));
              round={...round,status:'cashed',server_now:now,settled_at:now,
                outcome:{status:'cashed',cashout_cents:cents,crash_cents:cents+120,payout_chips:cents/100,settled_by:'player',settled_at:now}};
              server.finish();
            }
            if(server.lost('failSettle')) throw new Error('Failed to fetch');
            return {...round,server_now:new Date().toISOString(),elapsed_ms:Date.now()-Date.parse(round.started_at)};
          },
          crashHistory:async()=>[],
          plinkoHistory:async()=>[],
          floor:async()=>({ok:true,wins:[],crash_points:[],top_week:[]}),
        };
        export default DiamondGamesService;`,
      DiamondChoiceService: `import {server} from 'spinsServer';
        import {CHOICE_MODE,ROAD_LADDERS,minePrize} from './src/utils/diamondChoiceMath';
        import {diamondBonusMinimum} from './src/utils/diamondBonusPayout';
        const receipts=${JSON.stringify({ crossing: choiceReceipts.crossing, mines: choiceReceipts.mines })};
        const ROAD=ROAD_LADDERS[CHOICE_MODE.crossing];
        const MINES=Number(CHOICE_MODE.mines);
        const chips=1, minimum=diamondBonusMinimum(chips);
        const prizesFor=(game)=>game==='mines'
          ? Array.from({length:25-MINES},(_,i)=>{const p=minePrize(chips,MINES,i+1,minimum);return Number(p.numerator)/Number(p.denominator)/100;})
          : ROAD.map((m)=>(chips*m)/100);
        let round=null;
        /** A round the wheel award opened: the receipt this game really produced, before its first move. */
        export const openFixtureChoice=(input)=>round={...receipts[input.game],club_id:server.club,award_id:server.awardId,
          status:'open',picked:[],proof:null,payout_chips:0,commit_id:input.commitId,
          server_seed_hash:input.serverSeedHash,client_seed:input.seed,minimum_payout_chips:0.5,wheel_minimum_payout_chips:0.5};
        export const choiceStateFor=(game)=>({ok:true,available:true,frozen:server.frozen,reason:null,diamonds:12500,
          member_chips:245.5,is_member:true,diamonds_per_chip:100,bets:[100],
          max_steps:prizesFor(game).length,prizes:prizesFor(game),open_round:round&&round.status==='open'&&round.game===game?round:null,history:[],
          rounds_today:3,daily_limit:200,diamonds_today:300,seconds_until_next:0});
        export const parseChoiceRound=(value)=>value;
        export const parseChoiceState=(value)=>value;
        export const MOVE_NOT_TAKEN='The Game Could Not Take That Move';
        export class ChoiceMoveRefused extends Error{};
        export const moveRefusedByDatabase=()=>false;
        export const DiamondChoiceService={
          state:async(_club,game)=>choiceStateFor(game),
          act:async(current,action,cell)=>{
            server.calls.act++;
            if(!round||current.id!==round.id) throw new Error('Unknown Fixture Round');
            // One move for a step: a move sent again is answered by the round it made.
            if(round.status==='open'&&current.picked.length===round.picked.length){
              if(action==='pick') round={...round,picked:[...round.picked,cell===null?round.picked.length:cell]};
              else {round={...round,status:'cashed',payout_chips:round.prizes[round.picked.length-1],proof:receipts[round.game].proof};server.finish()}
            }
            if(server.lost('failAct')) throw new Error('Failed to fetch');
            return round;
          }};`,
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
      import AppLayout from './src/components/layouts/AppLayout';
      const start = new URLSearchParams(location.search).get('path') || '/clubs/fixture/wheel';
      /** Where the router is, for the spec: the journey is judged by its route.
          window.__leave is a way out from OUTSIDE the page (the footer, a deep
          link): the same router navigation those make. */
      function Where(){const at=useLocation();const go=useNavigate();document.documentElement.dataset.route=at.pathname;window.__leave=(to)=>go(to);return null;}
      const Elsewhere=({name})=><h1 data-elsewhere={name}>{name}</h1>;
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
            <Route path="*" element={<Elsewhere name="Another Page"/>}/>
          </Route></Routes>
        </MemoryRouter>);
    `,
      },
      bundle: true,
      jsx: 'automatic',
      write: false,
      outdir: '/tmp/diamond-spins-journey-fixture',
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
          name: 'local-wallet-boundaries',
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
