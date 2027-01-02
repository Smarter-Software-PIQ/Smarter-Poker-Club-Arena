import https from 'node:https';import fs from 'node:fs';
https.createServer({key:fs.readFileSync('k.pem'),cert:fs.readFileSync('c.pem')},(q,s)=>{let n=0;q.on('data',c=>n+=c.length);q.on('end',()=>setTimeout(()=>{const pad=+(q.headers['x-reply']||200);s.setHeader('content-type','application/json');s.end(JSON.stringify({n,pad:'y'.repeat(pad)}))},300))}).listen(8443);
