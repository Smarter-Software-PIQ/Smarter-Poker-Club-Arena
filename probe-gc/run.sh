cd /b; node -v; nproc
openssl version >/dev/null 2>&1 || true
( node tsrv.mjs & echo $! > s.pid ); sleep 1
for k in none fetchBody fetchShared fetchReply hash gzip log worker ws wsz; do timeout 60 node --max-semi-space-size=64 kinds.mjs $k 2; done
kill $(cat s.pid); ( node srv.mjs 300 & ); sleep 1
F="--max-old-space-size=12288 --max-semi-space-size=64 --expose-gc"
C="engw.mjs heap=1100 keepbuf=500 workers=3 wheap=250 secs=120 rate=40 buf=6 promo=6"
r(){ node $F "$@" | grep -v "^  The event"; }
r $C lbl=now
r --heap-growing-percent=50 $C lbl=grow50
r --heap-growing-percent=100 $C lbl=grow100
r --v8-pool-size=7 $C lbl=pool7
r $C lbl=keptShared kind=shared
r $C lbl=bodiesNotFetch send=http
r $C lbl=shared+bodies kind=shared send=http
r --heap-growing-percent=100 $C lbl=all kind=shared send=http
r --heap-growing-percent=100 --v8-pool-size=7 $C lbl=all+pool7 kind=shared send=http
r $C lbl=now-again
