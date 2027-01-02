// How many bytes of buffer memory are still held, per byte moved, once young collections have run.
import {Worker,isMainThread,parentPort} from 'node:worker_threads';
import {createHash} from 'node:crypto';import zlib from 'node:zlib';import fs from 'node:fs';import {createRequire} from 'node:module';
if(!isMainThread){parentPort.on('message',()=>{});}else{
const K=process.argv[2],MBS=+(process.argv[3]??2),SECS=20,SIZE=28000;process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';process.removeAllListeners('warning');
const str='{"a":"'+'x'.repeat(SIZE)+'"}';const mk=i=>({id:'p'+i,a:i,c:{x:i,y:[i,i+1,i+2,i+3]},m:new Map([[i,{v:i}]])});
const U='https://127.0.0.1:8443/';let real;
const shared=s=>{const b=Buffer.from(new SharedArrayBuffer(Buffer.byteLength(s)));b.write(s);return b;};
const w=K==='worker'?new Worker(new URL(import.meta.url)):null;const obj=K==='worker'?JSON.parse('['+Array(28).fill('{"a":'+JSON.stringify('x'.repeat(980))+'}')+']'):null;
const log=fs.openSync('/dev/null','w');
let ws;if(K==='ws'||K==='wsz'){const {WebSocketServer,WebSocket}=createRequire('/b/package.json')('ws');const s=new WebSocketServer({port:8097,perMessageDeflate:K==='wsz'});const c=[];s.on('connection',x=>c.push(x));ws=c;for(let i=0;i<8;i++)new WebSocket('ws://127.0.0.1:8097').on('message',()=>{}).on('error',()=>{});}
const ops={none(){},
 async fetchBody(){const r=await fetch(U,{method:'POST',body:str});JSON.parse(Buffer.from(await r.arrayBuffer()).toString());},
 async fetchShared(){const b=shared(str);if(!real)real=globalThis[Symbol.for('undici.globalDispatcher.1')];
   const r=await fetch(U,{method:'POST',body:str,dispatcher:{dispatch:(o,h)=>real.dispatch({...o,body:b},h)}});const j=JSON.parse(Buffer.from(await r.arrayBuffer()).toString());if(j.n!==Buffer.byteLength(str))throw Error('bytes '+j.n);},
 async fetchReply(){const r=await fetch(U,{method:'POST',body:'{}',headers:{'x-reply':String(SIZE)}});JSON.parse(Buffer.from(await r.arrayBuffer()).toString());},
 hash(){createHash('sha256').update(Buffer.from(str,'utf8')).digest('hex');},
 gzip(){zlib.deflateRawSync(Buffer.from(str),{level:1});},
 log(){fs.writeSync(log,str);},
 worker(){w.postMessage(obj);},
 ws(){for(const x of ws)x.send(str.slice(0,SIZE/8));},wsz(){for(const x of ws)x.send(str.slice(0,SIZE/8));}};
await new Promise(r=>setTimeout(r,800));if(K.startsWith('fetch'))await fetch(U,{method:'POST',body:'{}'}).then(r=>r.text());
const e0=process.memoryUsage().external;let n=0,err=0,owed=0,emsg;
setInterval(()=>{let o;for(let k=0;k<4000;k++)o=mk(k);owed+=MBS*1e6/SIZE/100;while(owed>=1){owed--;n++;try{const p=ops[K]();p?.catch?.(e=>{err++;emsg=String(e.cause??e)})}catch(e){err++;emsg=String(e)}}},10);
let peak=0;setInterval(()=>{peak=Math.max(peak,process.memoryUsage().external-e0)},200);
setTimeout(()=>{console.log(K.padEnd(12),'moved MB',(n*SIZE/1e6).toFixed(0),'buffer memory kept: peak MB',(peak/1e6).toFixed(1),'kept per MB/s moved',(peak/1e6/(n*SIZE/1e6/SECS)).toFixed(1),'err',err,emsg??'');process.exit()},SECS*1000);}
