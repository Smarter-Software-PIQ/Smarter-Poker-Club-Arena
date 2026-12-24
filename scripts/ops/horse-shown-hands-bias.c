// in: nb b[5] h1 h2 (h1=-1: no hero). out per line: 1326*3 floats: madepct, ehspct, equity vs hero (or -1)
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static int ev(const int*c,int n){int rc[13]={0},sc[4]={0},sm[4]={0},m=0;for(int i=0;i<n;i++){int r=c[i]>>2,s=c[i]&3;rc[r]++;sc[s]++;sm[s]|=1<<r;m|=1<<r;}
 #define ST(x) ({int q=((x)<<1)|((x)>>12&1),t=0;for(int k=12;k>=4;k--){if(((q>>(k-3))&31)==31){t=k;break;}}t;})
 int fl=-1;for(int s=0;s<4;s++)if(sc[s]>=5)fl=s;
 if(fl>=0){int t=ST(sm[fl]);if(t)return 8<<20|t;}
 int q=-1,t1=-1,t2=-1,p1=-1,p2=-1;for(int r=12;r>=0;r--){if(rc[r]==4)q=r;else if(rc[r]==3){if(t1<0)t1=r;else if(t2<0)t2=r;}else if(rc[r]==2){if(p1<0)p1=r;else if(p2<0)p2=r;}}
 if(q>=0){int k=-1;for(int r=12;r>=0;r--)if(r!=q&&rc[r]){k=r;break;}return 7<<20|q<<4|k;}
 if(t1>=0&&(t2>=0||p1>=0))return 6<<20|t1<<4|(t2>p1?t2:p1);
 if(fl>=0){int v=0,k=0;for(int r=12;r>=0&&k<5;r--)if(sm[fl]>>r&1){v=v<<4|r;k++;}return 5<<20|v;}
 int t=ST(m);if(t)return 4<<20|t;
 int v=0,k=0;
 if(t1>=0){v=t1;for(int r=12;r>=0&&k<2;r--)if(r!=t1&&rc[r]){v=v<<4|r;k++;}return 3<<20|v;}
 if(p2>=0){int kk=-1;for(int r=12;r>=0;r--)if(r!=p1&&r!=p2&&rc[r]){kk=r;break;}return 2<<20|p1<<8|p2<<4|kk;}
 if(p1>=0){v=p1;for(int r=12;r>=0&&k<3;r--)if(r!=p1&&rc[r]){v=v<<4|r;k++;}return 1<<20|v;}
 for(int r=12;r>=0&&k<5;r--)if(rc[r]){v=v<<4|r;k++;}return v;}
static int A[1326],B[1326],sv[1326];static int cmp(const void*a,const void*b){int x=*(int*)a,y=*(int*)b;return x<y?-1:x>y;}
static int cmpf(const void*a,const void*b){float x=*(float*)a,y=*(float*)b;return x<y?-1:x>y;}
static void pct(int*R,int*ok,float*o){int n=0;for(int i=0;i<1326;i++)if(ok[i])sv[n++]=R[i];qsort(sv,n,4,cmp);
 for(int i=0;i<1326;i++){if(!ok[i]){o[i]=-1;continue;}int lo=0,hi=n;while(lo<hi){int m=(lo+hi)/2;if(sv[m]<R[i])lo=m+1;else hi=m;}int a=lo;hi=n;while(lo<hi){int m=(lo+hi)/2;if(sv[m]<=R[i])lo=m+1;else hi=m;}o[i]=(a+(lo-a)/2.0)/n;}}
int main(){int k=0;for(int j=1;j<52;j++)for(int i=0;i<j;i++){A[k]=i;B[k]=j;k++;}
 int nb,b[5],h1,h2;unsigned rng=12345;
 while(scanf("%d %d %d %d %d %d %d %d",&nb,b,b+1,b+2,b+3,b+4,&h1,&h2)==8){int dead[52]={0};for(int i=0;i<nb;i++)dead[b[i]]=1;
  int ok[1326],R[1326],c[7];float mp[1326],eh[1326],eq[1326],tmp[1326];double sum[1326]={0};int cnt[1326]={0};
  for(int i=0;i<1326;i++){ok[i]=!dead[A[i]]&&!dead[B[i]];if(ok[i]){memcpy(c,b,nb*4);c[nb]=A[i];c[nb+1]=B[i];R[i]=ev(c,nb+2);}}
  pct(R,ok,mp);
  int NR=nb==5?1:nb==4?52:250;
  for(int z=0;z<NR;z++){int d2[52];memcpy(d2,dead,sizeof dead);int bb[5];memcpy(bb,b,nb*4);int n=nb;if(nb==4){if(dead[z])continue;bb[n++]=z;d2[z]=1;}else while(n<5){rng=rng*1103515245u+12345u;int x=(rng>>16)%52;if(d2[x])continue;d2[x]=1;bb[n++]=x;}
   int o2[1326];for(int i=0;i<1326;i++){o2[i]=!d2[A[i]]&&!d2[B[i]];if(o2[i]){memcpy(c,bb,20);c[5]=A[i];c[6]=B[i];R[i]=ev(c,7);}}
   pct(R,o2,tmp);for(int i=0;i<1326;i++)if(o2[i]){sum[i]+=tmp[i];cnt[i]++;}}
  {float s2[1326];int n=0;for(int i=0;i<1326;i++){eh[i]=ok[i]?sum[i]/(cnt[i]?cnt[i]:1):-1;if(ok[i])s2[n++]=eh[i];}qsort(s2,n,4,cmpf);
   for(int i=0;i<1326;i++)if(ok[i]){int lo=0,hi=n;while(lo<hi){int m=(lo+hi)/2;if(s2[m]<eh[i])lo=m+1;else hi=m;}eh[i]=(float)lo/n;}}
  for(int i=0;i<1326;i++)eq[i]=-1;
  if(h1>=0){dead[h1]=dead[h2]=1;double w[1326]={0};int nn[1326]={0};
   #define RUN {memcpy(c,bb,20);c[5]=h1;c[6]=h2;int hr=ev(c,7);for(int i=0;i<1326;i++){int x=A[i],y=B[i];if(dead[x]||dead[y])continue;int bad=0;for(int q=nb;q<5;q++)if(bb[q]==x||bb[q]==y)bad=1;if(bad)continue;c[5]=x;c[6]=y;int r=ev(c,7);w[i]+=hr>r?1:hr==r?.5:0;nn[i]++;}}
   int bb[5];memcpy(bb,b,nb*4);
   if(nb==5)RUN else if(nb==4){for(int x=0;x<52;x++)if(!dead[x]){bb[4]=x;RUN}}
   else for(int x=0;x<52;x++)if(!dead[x])for(int y=x+1;y<52;y++)if(!dead[y]){rng=rng*1103515245u+12345u;if((rng>>16)%5)continue;bb[3]=x;bb[4]=y;RUN}
   for(int i=0;i<1326;i++)if(nn[i])eq[i]=w[i]/nn[i];}
  fwrite(mp,4,1326,stdout);fwrite(eh,4,1326,stdout);fwrite(eq,4,1326,stdout);}
}
