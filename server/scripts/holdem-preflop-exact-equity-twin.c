// Exact heads-up preflop equity table, the C twin of holdem-preflop-exact-equity-gen.ts (PLO lead-17 nlh-sat3,
// 2026-12-10). Hero class rep (first combo) vs every villain combo of classes at or after it, full C(48,5) board
// enumeration, no sampling. Build: cc -O3 -o eq holdem-preflop-exact-equity-twin.c. Run: ./eq <part> <nparts>
// (parts interleave hero classes). Lines: H V n S (S = sum over compatible villain combos of 2*wins+ties over all
// boards). Class order here is its own; the generator maps classes by name (--from-tsv).
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
static const char *R="23456789TJQKA";
static inline int topbit(unsigned m){return 31-__builtin_clz(m);}
static inline unsigned topk(unsigned m,int k){while(__builtin_popcount(m)>k)m&=m-1;return m;}
static inline unsigned straight(unsigned m){ // returns top rank+1 or 0
  unsigned s=m&(m>>1)&(m>>2)&(m>>3)&(m>>4);
  if(s) return topbit(s)+4+1;
  if((m&0x100F)==0x100F) return 3+1; // wheel, top=5 (rank idx 3)
  return 0;}
static inline uint32_t ev(unsigned a,unsigned b,unsigned c,unsigned d){
  unsigned fs=0;
  if(__builtin_popcount(a)>=5)fs=a;else if(__builtin_popcount(b)>=5)fs=b;else if(__builtin_popcount(c)>=5)fs=c;else if(__builtin_popcount(d)>=5)fs=d;
  if(fs){unsigned st=straight(fs); if(st) return (8u<<26)|st; }
  unsigned u=a|b|c|d;
  unsigned four=a&b&c&d;
  if(four){unsigned q=1u<<topbit(four);return (7u<<26)|(q<<13)|(1u<<topbit(u&~q));}
  unsigned three=(a&b&c)|(a&b&d)|(a&c&d)|(b&c&d);
  unsigned two=(a&b)|(a&c)|(a&d)|(b&c)|(b&d)|(c&d);
  if(three){unsigned t=1u<<topbit(three);unsigned p=two&~t;if(p)return (6u<<26)|(t<<13)|(1u<<topbit(p));}
  if(fs) return (5u<<26)|(topk(fs,5)<<13);
  unsigned st=straight(u); if(st) return (4u<<26)|st;
  if(three){unsigned t=1u<<topbit(three);return (3u<<26)|(t<<13)|topk(u&~t,2);}
  if(two){ if(__builtin_popcount(two)>=2){unsigned tp=topk(two,2);return (2u<<26)|(tp<<13)|(1u<<topbit(u&~tp));}
    return (1u<<26)|(two<<13)|topk(u&~two,3);}
  return topk(u,5)<<13;
}
int ncls=0; char cname[169][4]; int crank[169][2]; int ctype[169]; // 0 pair 1 suited 2 off
int main(int argc,char**argv){
  int part=atoi(argv[1]),np=atoi(argv[2]);
  for(int i=12;i>=0;i--)for(int j=12;j>=0;j--){
    if(i==j){sprintf(cname[ncls],"%c%c",R[i],R[i]);crank[ncls][0]=i;crank[ncls][1]=i;ctype[ncls]=0;ncls++;}
    else if(i>j){sprintf(cname[ncls],"%c%cs",R[i],R[j]);crank[ncls][0]=i;crank[ncls][1]=j;ctype[ncls]=1;ncls++;
                 sprintf(cname[ncls],"%c%co",R[i],R[j]);crank[ncls][0]=i;crank[ncls][1]=j;ctype[ncls]=2;ncls++;}}
  // all 1326 combos with class
  int cc=0; int ca[1326],cb[1326],ccl[1326];
  for(int x=0;x<52;x++)for(int y=x+1;y<52;y++){int rx=x/4,ry=y/4,sx=x%4,sy=y%4;int hi=rx>ry?rx:ry,lo=rx>ry?ry:rx;int t=rx==ry?0:(sx==sy?1:2);
    int k;for(k=0;k<169;k++)if(crank[k][0]==hi&&crank[k][1]==lo&&ctype[k]==t)break; ca[cc]=x;cb[cc]=y;ccl[cc]=k;cc++;}
  int Hmax=getenv("HMAX")?atoi(getenv("HMAX")):169; for(int H=part;H<Hmax;H+=np){
    // rep: first combo of class H
    int h0=-1,h1=-1;for(int i=0;i<cc;i++)if(ccl[i]==H){h0=ca[i];h1=cb[i];break;}
    uint64_t hm=(1ull<<h0)|(1ull<<h1);
    int vl[1326],nv=0; for(int i=0;i<cc;i++){ if(ccl[i]<H)continue; uint64_t m=(1ull<<ca[i])|(1ull<<cb[i]); if(m&hm)continue; vl[nv++]=i;}
    uint64_t *acc=calloc(1326,8); uint64_t vm[1326];for(int k=0;k<nv;k++){int i=vl[k];vm[k]=(1ull<<ca[i])|(1ull<<cb[i]);}
    int deck[50],nd=0;for(int x=0;x<52;x++)if(!((hm>>x)&1))deck[nd++]=x;
    for(int i1=0;i1<nd;i1++)for(int i2=i1+1;i2<nd;i2++)for(int i3=i2+1;i3<nd;i3++)for(int i4=i3+1;i4<nd;i4++)for(int i5=i4+1;i5<nd;i5++){
      int bd[5]={deck[i1],deck[i2],deck[i3],deck[i4],deck[i5]};
      unsigned s[4]={0,0,0,0}; uint64_t bm=0;
      for(int q=0;q<5;q++){s[bd[q]&3]|=1u<<(bd[q]>>2);bm|=1ull<<bd[q];}
      unsigned t[4]={s[0],s[1],s[2],s[3]}; t[h0&3]|=1u<<(h0>>2); t[h1&3]|=1u<<(h1>>2);
      uint32_t hs=ev(t[0],t[1],t[2],t[3]);
      for(int k=0;k<nv;k++){ if(vm[k]&bm)continue; int i=vl[k];
        unsigned v[4]={s[0],s[1],s[2],s[3]}; v[ca[i]&3]|=1u<<(ca[i]>>2); v[cb[i]&3]|=1u<<(cb[i]>>2);
        uint32_t vs=ev(v[0],v[1],v[2],v[3]); acc[k]+= hs>vs?2:(hs==vs?1:0);} }
    uint64_t S[169]={0};int n[169]={0};
    for(int k=0;k<nv;k++){S[ccl[vl[k]]]+=acc[k];n[ccl[vl[k]]]++;}
    for(int V=H;V<169;V++) if(n[V]) printf("%s\t%s\t%d\t%llu\n",cname[H],cname[V],n[V],(unsigned long long)S[V]);
    fflush(stdout); free(acc);
  }
}
