// Promotion-driven: plain objects that live ~3 s then die, no buffers unless buf>0 (small buffers per turn).
import http from 'node:http';import {Worker,isMainThread} from 'node:worker_threads';import {performance,PerformanceObserver,monitorEventLoopDelay} from 'node:perf_hooks';
const A=Object.fromEntries(process.argv.slice(2).map(s=>s.split('=')));
const HEAP=+(A.heap??1100),PROMO=+(A.promo??8),BUF=+(A.buf??0),SECS=+(A.secs??60),KEEPBUF=+(A.keepbuf??0),RATE=+(A.rate??40),BODY=+(A.body??28000),SEND=A.send??'fetch',KIND=A.kind??'buffer',LBL=A.lbl??'';
const mk=i=>({id:'p'+i,a:i,b:i*1.5,c:{x:i,y:[i,i+1,i+2,i+3],z:{n:i}},m:new Map([[i,{v:i}],[i+1,{v:i}]])});
const W=+(A.workers??0),WHEAP=+(A.wheap??250);
if(!isMainThread){const kept=[];let i=0;while(i*0.7<WHEAP*1000)kept.push(mk(i++));globalThis.__k=kept;const live=[];
 setInterval(()=>{const m=[];for(let k=0;k<9000;k++){const o=mk(k);if(k%10===0)m.push(o);}live.push(m);if(live.length>200)live.shift();},10);await new Promise(()=>{});}
const ws=[];for(let k=0;k<W;k++)ws.push(new Worker(new URL(import.meta.url),{argv:process.argv.slice(2),resourceLimits:{maxOldGenerationSizeMb:2048,maxYoungGenerationSizeMb:64}}));
const kept=[];let i=0;while(process.memoryUsage().heapUsed<HEAP*1e6){for(let k=0;k<20000;k++)kept.push(mk(i++));}
globalThis.__k=kept;const kb=[];for(let k=0;k<KEEPBUF*10;k++)kb.push(KIND==='shared'?Buffer.from(new SharedArrayBuffer(100000)):KIND==='string'?Buffer.alloc(100000,65+k%26).toString('latin1'):Buffer.alloc(100000));globalThis.__b=kb;for(let k=0;k<3;k++)globalThis.gc();
const per=(PROMO*1e6/100/700)|0; // ~700 B an object
import {LoopHoldMonitor,describeLoopHold} from './lhm.mjs';import {inLoopSection} from './ls.mjs';const KN={1:'minor',4:'major',8:'incremental',16:'weakcb'};const tot={held:0,cyc:0,rep:0,un:0,n:0};const lhm=new LoopHoldMonitor({count:x=>{tot.n++;tot.held+=x.heldMs;tot.cyc+=x.inGcCycleMs;tot.rep+=x.reportedGcMs;tot.un+=x.unclaimedMs},report:r=>console.log('  '+describeLoopHold(r))});setInterval(()=>lhm.tick(),50);const gcs=[];new PerformanceObserver(l=>{for(const e of l.getEntries())lhm.noteGc({kind:KN[e.detail.kind],startTime:e.startTime,duration:e.duration})||gcs.push([e.startTime,e.duration,e.detail.kind])}).observe({entryTypes:['gc']});
const src=JSON.stringify('x'.repeat(BODY));let u=0,done=0,err=0;const agent=new http.Agent({keepAlive:true,maxSockets:64});
const one=async()=>{const body=src+' '.repeat(u++%7);
 if(SEND==='fetch'){const r=await fetch('http://127.0.0.1:8099/',{method:'POST',body,headers:{'content-type':'application/json'}});await r.arrayBuffer();}
 else await new Promise((ok,no)=>{const q=http.request({port:8099,method:'POST',agent,headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},s=>{s.setEncoding('utf8');let t='';s.on('data',c=>t+=c);s.on('end',()=>ok(t))});q.on('error',no);q.end(body);});done++;};
const live=[],lb=[],turns=[];
await new Promise(r=>setTimeout(r,1500));gcs.length=0;let peak=0;const rss0=process.memoryUsage.rss();
const h=monitorEventLoopDelay({resolution:20});h.enable();let owed=0;if(RATE)setInterval(()=>{owed+=RATE/50;while(owed>=1){owed--;one().catch(()=>err++)}},20);let lp=performance.now();const holds=[];setInterval(()=>{const t=performance.now();if(t-lp>220)holds.push(t-lp-20|0);lp=t;},20);
setInterval(()=>inLoopSection('horse_turn',()=>{const a=performance.now();let o;for(let k=0;k<3000;k++)o=mk(k);const m=[];for(let k=0;k<per;k++)m.push(mk(k));live.push(m);if(live.length>300)live.shift();
 if(BUF){const b=[];for(let k=0;k<BUF;k++)b.push(Buffer.allocUnsafeSlow(1024));lb.push(b);if(lb.length>30)lb.shift();}
 turns.push(performance.now()-a);}),10);
setInterval(()=>{peak=Math.max(peak,process.memoryUsage.rss())},500);
setTimeout(()=>{const maj=gcs.filter(g=>g[2]===4);turns.sort((a,b)=>b-a);const m=process.memoryUsage();
 console.log('monitor totals',JSON.stringify(tot));console.log(JSON.stringify({lbl:LBL,kind:KIND,flags:process.execArgv.filter(x=>!/max-|expose|trace/.test(x)).join(' '),send:SEND,rate:RATE,done,err,holdsOver200:holds.length,holdSumMs:holds.reduce((a,b)=>a+b,0),workers:W,promo:PROMO,buf:BUF,keepbuf:KEEPBUF,heap:m.heapUsed/1e6|0,ext:m.external/1e6|0,peakRssMB:peak/1e6|0,majors:maj.length,minors:gcs.filter(g=>g[2]===1).length,repMax:Math.max(0,...maj.map(g=>g[1]))|0,loopMax:h.max/1e6|0,p99:h.percentile(99)/1e6|0,worst:turns.slice(0,6).map(x=>x|0)}));process.exit()},SECS*1000);
