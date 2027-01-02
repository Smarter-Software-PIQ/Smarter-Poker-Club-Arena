import http from 'node:http';
http.createServer((q,s)=>{let n=0;q.on('data',c=>n+=c.length);q.on('end',()=>setTimeout(()=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({ok:true,n,pad:'y'.repeat(4000)}))},+process.argv[2]||300))}).listen(8099);
