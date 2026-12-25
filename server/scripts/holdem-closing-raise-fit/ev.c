// in: nb b[5] h1 h2 . out per line float32: 1326 x (region 0..5 or -1), 1326 x madepct, 1326 x eq of hero vs combo (or -1 if h1<0/impossible)
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static int STR[8192];
static int st_(int m){int q=(m<<1)|(m>>12&1);for(int k=12;k>=3;k--){int w=0;(void)w;}
 for(int t=13;t>=4;t--)if(((q>>(t-4))&31)==31)return t;return 0;}
static int ev(const int*c,int n){int rc[13]={0},sc[4]={0},sm[4]={0},m=0;for(int i=0;i<n;i++){int r=c[i]>>2,s=c[i]&3;rc[r]++;sc[s]++;sm[s]|=1<<r;m|=1<<r;}
 int fl=-1;for(int s=0;s<4;s++)if(sc[s]>=5)fl=s;
 if(fl>=0){int t=STR[sm[fl]];if(t)return 8<<20|t;}
 int q=-1,t1=-1,t2=-1,p1=-1,p2=-1;for(int r=12;r>=0;r--){if(rc[r]==4)q=r;else if(rc[r]==3){if(t1<0)t1=r;else if(t2<0)t2=r;}else if(rc[r]==2){if(p1<0)p1=r;else if(p2<0)p2=r;}}
 if(q>=0){int k=0;for(int r=12;r>=0;r--)if(r!=q&&rc[r]){k=r;break;}return 7<<20|q<<4|k;}
 if(t1>=0&&(t2>=0||p1>=0))return 6<<20|t1<<4|(t2>p1?t2:p1);
 if(fl>=0){int v=0,k=0;for(int r=12;r>=0&&k<5;r--)if(sm[fl]>>r&1){v=v<<4|r;k++;}return 5<<20|v;}
 int t=STR[m];if(t)return 4<<20|t;int v=0,k=0;
 if(t1>=0){v=t1;for(int r=12;r>=0&&k<2;r--)if(r!=t1&&rc[r]){v=v<<4|r;k++;}return 3<<20|v;}
 if(p2>=0){int kk=0;for(int r=12;r>=0;r--)if(r!=p1&&r!=p2&&rc[r]){kk=r;break;}return 2<<20|p1<<8|p2<<4|kk;}
 if(p1>=0){v=p1;for(int r=12;r>=0&&k<3;r--)if(r!=p1&&rc[r]){v=v<<4|r;k++;}return 1<<20|v;}
 for(int r=12;r>=0&&k<5;r--)if(rc[r]){v=v<<4|r;k++;}return v;}
static int cmp(const void*a,const void*b){int x=*(int*)a,y=*(int*)b;return x<y?-1:x>y;}
static int draw(const int*b,int nb,int x,int y){ // holdemRealDraw
 int bs[4]={0},hs[4]={0},bm=0,hm=0;for(int i=0;i<nb;i++){bs[b[i]&3]++;bm|=1<<(b[i]>>2);}hs[x&3]++;hs[y&3]++;hm=1<<(x>>2)|1<<(y>>2);
 for(int s=0;s<4;s++)if(hs[s]&&bs[s]+hs[s]==4)return 1;int f=bm|hm;if(STR[f])return 0;int o=0;
 for(int r=0;r<13;r++)if(!(f>>r&1)){int t=STR[f|1<<r],u=STR[bm|1<<r];if(t&&t>u)o++;}return o>=2;}
int main(){for(int i=0;i<8192;i++)STR[i]=st_(i);int A[1326],B[1326],k=0;for(int j=1;j<52;j++)for(int i=0;i<j;i++){A[k]=i;B[k]=j;k++;}
 int nb,b[5],h1,h2;
 while(scanf("%d %d %d %d %d %d %d %d",&nb,b,b+1,b+2,b+3,b+4,&h1,&h2)==8){int dead[52]={0};for(int i=0;i<nb;i++)dead[b[i]]=1;if(h1>=0)dead[h1]=dead[h2]=1;
  static int R[1326],sv[1326];static float rg[1326],mp[1326],eq[1326];int n=0,c[7];memcpy(c,b,sizeof(int)*nb);
  for(int i=0;i<1326;i++){R[i]=-1;if(dead[A[i]]||dead[B[i]])continue;c[nb]=A[i];c[nb+1]=B[i];R[i]=ev(c,nb+2);sv[n++]=R[i];}qsort(sv,n,sizeof(int),cmp);
  for(int i=0;i<1326;i++){rg[i]=-1;mp[i]=-1;eq[i]=-1;if(R[i]<0)continue;int lo=0,hi=n;while(lo<hi){int m=(lo+hi)/2;if(sv[m]<R[i])lo=m+1;else hi=m;}int a=lo;hi=n;while(lo<hi){int m=(lo+hi)/2;if(sv[m]<=R[i])lo=m+1;else hi=m;}
   float p=(a+(lo-a)/2.0)/n;mp[i]=p;rg[i]=p>=.975?0:p>=.93?1:p>=.85?2:p>=.70?3:draw(b,nb,A[i],B[i])?4:5;}
  float hp=-1;
  if(h1>=0){c[nb]=h1;c[nb+1]=h2;int r=ev(c,nb+2);int lo=0,eqn=0;for(int i=0;i<n;i++){if(sv[i]<r)lo++;else if(sv[i]==r)eqn++;}hp=(lo+eqn/2.0)/n;
   static double w[1326];static int nn[1326];memset(w,0,sizeof w);memset(nn,0,sizeof nn);int L[52],m=0;for(int i=0;i<52;i++)if(!dead[i])L[m++]=i;
   int bb[7];memcpy(bb,b,sizeof(int)*nb);int cnt=0;
   for(int i=0;i<m;i++)for(int j=(nb==4?51+m:i+1);nb==4?j==51+m:j<m;j++){int x=L[i],y=nb==4?-1:L[j];if(nb==3&&(cnt++%9))continue;bb[nb]=x;if(y>=0)bb[nb+1]=y;bb[5]=h1;bb[6]=h2;int hr=ev(bb,7);
     for(int q=0;q<1326;q++){if(R[q]<0||A[q]==x||B[q]==x||A[q]==y||B[q]==y)continue;bb[5]=A[q];bb[6]=B[q];int v=ev(bb,7);w[q]+=hr>v?1:hr==v?.5:0;nn[q]++;}}
   for(int i=0;i<1326;i++)if(nn[i])eq[i]=w[i]/nn[i];}
  fwrite(&hp,4,1,stdout);fwrite(rg,4,1326,stdout);fwrite(mp,4,1326,stdout);fwrite(eq,4,1326,stdout);}
}
