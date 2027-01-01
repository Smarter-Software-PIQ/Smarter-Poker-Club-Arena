"""Original monthly reward art. Shapes are drawn here, lit as brushed silver, enamel and cut gems from a height field."""
import math, sys, os, numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage as ndi
from shapely.geometry import Polygon, Point, LineString, box, MultiPolygon
from shapely.ops import unary_union
from shapely import affinity as A
N=600; SS=2
# ---------- shapes, y up, unit canvas ----------
def poly(p): return Polygon(p).buffer(0)
def polar(f,n=720): return poly([(f(t)*math.sin(t),f(t)*math.cos(t)) for t in np.linspace(0,2*math.pi,n,endpoint=False)])
def bez(*seg,n=40):
    out=[]
    for a,b,c,d in seg:
        for t in np.linspace(0,1,n,endpoint=False):
            u=1-t; out.append(tuple(u**3*a[i]+3*u*u*t*b[i]+3*u*t*t*c[i]+t**3*d[i] for i in(0,1)))
    return out
def mirror(pts): return poly(pts+[(-x,y) for x,y in reversed(pts)])
def star(n,R,r,rot=0): return poly([((R if i%2==0 else r)*math.sin(rot+i*math.pi/n),(R if i%2==0 else r)*math.cos(rot+i*math.pi/n)) for i in range(2*n)])
def fit(g,s,cx=0,cy=0):
    x0,y0,x1,y1=g.bounds; k=2*s/max(x1-x0,y1-y0); g=A.translate(g,-(x0+x1)/2,-(y0+y1)/2); return A.translate(A.scale(g,k,k,origin=(0,0)),cx,cy)
def ring(g,w): return g.difference(g.buffer(-w))
def rot(g,a,o=(0,0)): return A.rotate(g,a,origin=o)
def leafshape(l,w): return mirror(bez(((0,0),(w*.9,l*.15),(w,l*.6),(0,l))))
def m_star():
    a=star(4,1,.2); b=star(4,.62,.17,math.pi/4); return [('chisel',unary_union([b])),('chisel',a)]
def m_heart(): 
    return [('round',mirror(bez(((0,.55),(.12,.95),(.98,1.05),(.98,.32)),((.98,.32),(.98,-.25),(.3,-.55),(0,-.95)))))]
def m_club():
    c=[Point(0,.42).buffer(.4),Point(-.45,-.2).buffer(.4),Point(.45,-.2).buffer(.4),Point(0,0).buffer(.25)]
    stem=mirror(bez(((0,0),(.06,-.3),(.1,-.7),(.36,-.95)))+[(0,-.95)])
    return [('round',unary_union(c+[stem]))]
def drop(r=.62): return mirror(bez(((0,1),(.12,.6),(r,.15),(r,-.35)),((r,-.35),(r,-.75),(.35,-.98),(0,-.98))))
def m_rain():
    return [('round',fit(drop(),.62,0,.12)),('round',fit(drop(),.3,-.62,-.42)),('round',fit(drop(),.3,.62,-.42))]
def m_bloom():
    p=leafshape(1,.62); back=[rot(A.scale(p,.94,.94,origin=(0,0)),36+72*i) for i in range(5)]; 
    return [('chisel',b) for b in back]+[('chisel',rot(p,72*i)) for i in range(5)]+[('dome',Point(0,0).buffer(.2))]
def m_sun():
    rays=[]
    for i in range(16):
        l=1 if i%2==0 else .76; w=.115 if i%2==0 else .09
        rays.append(('chisel',rot(poly([(-w,.5),(0,l),(w,.5)]),i*22.5)))
    return rays+[('dome',Point(0,0).buffer(.42))]
def m_bolt(): return [('chisel',poly([(.18,1),(-.52,-.08),(-.06,-.08),(-.24,-1),(.54,.22),(.08,.22),(.42,1)]))]
def m_wave():
    crest=bez(((-1,-.55),(-.75,.1),(-.35,.8),(.3,.78)),((.3,.78),(.72,.76),(.95,.42),(.82,.1)),((.82,.1),(.72,.36),(.4,.44),(.2,.24)),((.2,.24),(.0,.02),(.12,-.32),(.98,-.5)),((.98,-.5),(.5,-.72),(-.5,-.72),(-1,-.55)))
    g=poly(crest); out=[('chisel',g)]
    for i,(y,s) in enumerate([(-.78,.92),(-.95,.62)]):
        out.append(('round',LineString([(x*s,y+.045*math.sin(x*9+i)) for x in np.linspace(-1,1,60)]).buffer(.042)))
    return out
def m_peak():
    a=poly([(-1,-.6),(-.42,.38),(-.2,.05),(.1,-.6)]); b=poly([(-.62,-.6),(.18,.92),(.98,-.6)])
    snow=poly([(.18,.92),(-.105,.375),(.02,.24),(.12,.42),(.24,.2),(.34,.42),(.47,.37)])
    return [('chisel',a),('chisel',b),('gem',snow)]
def m_flame():
    o=poly(bez(((0,-.98),(-.75,-.95),(-.86,-.2),(-.42,.2)),((-.42,.2),(-.38,.0),(-.3,-.08),(-.2,-.1)),((-.2,-.1),(-.3,.45),(.05,.8),(.22,1.0)),((.22,1.0),(.2,.55),(.78,.3),(.72,-.32)),((.72,-.32),(.7,-.75),(.35,-.98),(0,-.98))))
    i=poly(bez(((.02,-.86),(-.36,-.84),(-.36,-.4),(-.02,.02)),((-.02,.02),(.02,-.2),(.38,-.3),(.36,-.58)),((.36,-.58),(.34,-.78),(.2,-.86),(.02,-.86))))
    return [('chisel',o),('gem',i)]
def m_leaf():
    half=[(0,1),(.13,.72),(.27,.8),(.24,.5),(.46,.62),(.5,.5),(.82,.52),(.7,.3),(.95,.17),(.62,-.05),(.66,-.25),(.3,-.2),(.06,-.32),(.05,-.95)]
    g=mirror(half); v=[LineString([(0,-.9),(0,.72)]),LineString([(0,-.2),(.6,.36)]),LineString([(0,-.2),(-.6,.36)]),LineString([(0,.1),(.26,.55)]),LineString([(0,.1),(-.26,.55)])]
    return [('chisel',g),('groove',unary_union([x.buffer(.018) for x in v]).intersection(g))]
def m_tree():
    t=[]
    for y,w,h in[(-.72,.78,.72),(-.28,.6,.66),(.14,.42,.62)]:
        t.append(('chisel',mirror([(0,y+h),(w*.55,y+h*.32),(w,y),(w*.5,y+.07),(0,y-.03)])))
    return [('chisel',box(-.11,-1,.11,-.68))]+t+[('dome',fit(star(5,1,.42),.17,0,.84))]
def m_flake():
    arm=[LineString([(0,0),(0,.96)]).buffer(.062,cap_style=2)]
    for y,l in[(.36,.24),(.6,.27),(.8,.13)]:
        for s in(-1,1): arm.append(LineString([(0,y),(s*l,y+l*.72)]).buffer(.05,cap_style=2))
    tip=poly([(0,1.02),(.085,.9),(0,.78),(-.085,.9)]); arm=unary_union(arm+[tip])
    return [('chisel',unary_union([rot(arm,60*i) for i in range(6)]+[star(6,.24,.21)]))]
# ---------- height field ----------
def raster(g):
    im=Image.new('L',(N*SS,N*SS),0); d=ImageDraw.Draw(im); f=lambda c:[((x+1.06)/2.12*N*SS,(1.06-y)/2.12*N*SS) for x,y in c]
    for p in (g.geoms if hasattr(g,'geoms') else [g]):
        if p.geom_type!='Polygon' or p.is_empty: continue
        d.polygon(f(p.exterior.coords),fill=255)
        for h in p.interiors: d.polygon(f(h.coords),fill=0)
    return np.asarray(im)>127
PX=2.12/(N*SS)
def dist(m):
    ys,xs=np.where(m.any(1))[0],np.where(m.any(0))[0]; y0,y1,x0,x1=max(ys[0]-1,0),ys[-1]+2,max(xs[0]-1,0),xs[-1]+2
    d=np.zeros(m.shape); d[y0:y1,x0:x1]=ndi.distance_transform_edt(np.pad(m[y0:y1,x0:x1],1))[1:-1,1:-1]*PX; return d
def down(a): return a.reshape(N,SS,N,SS).mean((1,3))
SIL,DARK,ENA,GEM,LEA=1,2,3,4,5
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve
def puff(m):
    """A smooth cushion over any outline: no creases where lobes meet."""
    ys,xs=np.where(m.any(1))[0],np.where(m.any(0))[0]; y0,y1,x0,x1=ys[0],ys[-1]+1,xs[0],xs[-1]+1; f=max(1,int(max(y1-y0,x1-x0)/190)+1)
    c=np.pad(m[y0:y1,x0:x1],2*f); H,W=(c.shape[0]//f)*f,(c.shape[1]//f)*f; q=c[:H,:W].reshape(H//f,f,W//f,f).mean((1,3))>.5
    n=q.sum(); ix=np.full(q.shape,-1); ix[q]=np.arange(n); R,C=[np.arange(n)],[np.arange(n)]; V=[np.full(n,4.)]
    for a,b in((0,1),(0,-1),(1,0),(-1,0)):
        j=np.roll(ix,(a,b),(0,1))[q]; k=j>=0; R.append(np.arange(n)[k]); C.append(j[k]); V.append(np.full(k.sum(),-1.))
    u=np.zeros(q.shape); u[q]=spsolve(coo_matrix((np.concatenate(V),(np.concatenate(R),np.concatenate(C))),(n,n)).tocsc(),np.ones(n)); u=np.sqrt(np.clip(ndi.zoom(u,f,order=1),0,None)); u/=u.max()
    full=np.zeros_like(c,float); full[:u.shape[0],:u.shape[1]]=u; full=ndi.gaussian_filter(full,f*.9); o=np.zeros(m.shape); o[y0:y1,x0:x1]=full[2*f:2*f+y1-y0,2*f:2*f+x1-x0]; return o
class Relief:
    def __init__(s):
        n=N*SS; s.h=np.full((n,n),-1.0,np.float32); s.mat=np.zeros((n,n),np.uint8); s.deep=np.zeros((n,n,3),np.float32); s.light=np.zeros((n,n,3),np.float32); s.edge=np.zeros((n,n),np.float32); s.lit=np.zeros((n,n),np.float32)
    def add(s,g,z,kind='bevel',w=.04,t=.04,mat='silver',col=None,rgh=None,follow=False):
        m=raster(g)
        if not m.any(): return
        d=dist(m); q=np.clip(d/max(w,1e-4),0,1)
        if kind=='puff': pf=puff(m)*t
        p={'chisel':q*t,'bevel':(1-(1-q)**2)*t,'round':np.sqrt(1-(1-q)**2)*t,'dome':np.sqrt(1-(1-q)**2)*t,'flat':q*0,'puff':q*0}[kind]
        if kind=='puff': p=pf
        s.h=np.where(m,(s.h if follow else z)+p,s.h).astype(np.float32)
        k=SIL if mat=='silver' and col is None else DARK if mat=='silver' else {'enamel':ENA,'gem':GEM,'leather':LEA}[mat]
        s.mat[m]=k; s.edge[m]=np.clip(d[m]/.10,0,1)
        if col is not None and k!=DARK:
            a,b=(col if len(np.shape(col))==2 else (col,col)); s.deep[m]=a; s.light[m]=b
    def light_(s,g,p=1.0):
        m=raster(g).astype(np.float32); s.lit=np.maximum(s.lit,np.clip(ndi.gaussian_filter(m,1.0)*.95+ndi.gaussian_filter(m,7)*.8+ndi.gaussian_filter(m,22)*.6,0,1.2)*p)
    def motif(s,parts,g_of,z,t=.10,gem=None,mat='silver',w=None):
        for k,g in parts:
            g=g_of(g)
            if k=='groove':
                if mat!='gem': s.add(g,-.03,'flat',follow=True,col=1)
                continue
            m=raster(g)
            if not m.any(): continue
            inr=dist(m).max(); ww=max((w or 1)*inr,.008); gm=k=='gem' or mat=='gem'
            if mat=='gem' and k!='gem': s.add(g.buffer(.036),z,'round',.02,.03); s.add(g.buffer(.006),z+.03,'flat',col=1)
            else: s.add(g.buffer(.014),z,'flat',col=1)
            s.add(g,z+(.02 if k=='gem' else .012),'chisel' if k=='gem' else 'puff' if k=='round' and inr>.07 else k,ww,min(t*(1.0 if k=='chisel' else 1.7),ww*(1.1 if k=='chisel' else .95)),'gem' if gm else 'silver',col=gem if gm else None)
RNG=np.random.default_rng(7)
def dist_in(r):
    b=np.zeros(r.mat.shape,bool); e=np.abs(np.diff(r.mat.astype(int),axis=0,prepend=0))+np.abs(np.diff(r.mat.astype(int),axis=1,prepend=0))>0; return ndi.distance_transform_edt(~e)*PX
def noise(n,sx,sy):
    b=ndi.gaussian_filter(RNG.normal(size=(n,n)),(sy,sx)); return (b/b.std()).astype(np.float32)
def smooth(a,b,x): t=np.clip((x-a)/(b-a),0,1); return t*t*(3-2*t)
def shade(r,thick=0,light=(-.52,.70),rough=1.0,relief=1.0):
    """Returns RGBA at N*SS. Light sits up and to the left, as in the existing set."""
    n=N*SS; solid=r.h>-.5; h=np.where(solid,r.h,0)*relief; far=smooth(.02,.05,dist_in(r))
    gy,gx=np.gradient(ndi.gaussian_filter(h,1.1),PX); wy,wx=np.gradient(ndi.gaussian_filter(h,4.6),PX); gx=gx*(1-far)+wx*far; gy=gy*(1-far)+wy*far 
    nz=1/np.sqrt(1+gx*gx+gy*gy); nx=-gx*nz; ny=gy*nz
    k=nx*light[0]+ny*light[1]; side=nx*light[1]-ny*light[0]
    yy,xx=np.mgrid[0:n,0:n]*PX-1.06
    # soft occlusion and a cast shadow from whatever stands above
    base=np.where(solid,h,h[solid].min()); occ=sum(np.clip(ndi.gaussian_filter(base,q)-base,0,None)*w for q,w in((5,5),(14,5),(34,3))); ao=np.exp(-occ*3.2)
    sh=np.zeros_like(h)
    for i in range(1,15):
        st=i*2.2; sh=np.maximum(sh,ndi.shift(base,(st*.72,st*.55),order=0,mode='nearest')-base-st*PX*.62)
    ao*=1-.6*smooth(0,.035,ndi.gaussian_filter(sh,1.6))
    # silver: dark steel through white, with the polished dark band just past the terminator
    flat=smooth(.975,.998,nz); grad=-.16*(xx*.55+yy*.85)
    sheen=.17*np.cos(np.arctan2(yy+1.6,xx-1.5)*5-.4)+.10*np.sin((xx*.9+yy*1.3)*3.1+.6); lum=.655+grad*1.2+sheen*(.45+.55*flat)+np.where(k>=0,.50*smooth(0,.50,k),-.50*smooth(0,.62,-k))
    lum-=.22*np.exp(-((k-.17)/.07)**2)*(1-flat)+.10*np.exp(-((k+.62)/.10)**2)*-1.6
    lum+=.42*np.clip(k-.42,0,1)+.05*side*(1-flat)
    br=noise(n,26,.8)*.018+noise(n,3,3)*.006; lum+=br*rough*(.35+.55*flat)
    spec=np.exp(-((nx-light[0]*.62)**2+(ny-light[1]*.62)**2)/.035)*(1-flat); lum+=.38*spec; lum+=.20*np.exp(-((nx+light[0]*.72)**2+(ny+light[1]*.72)**2)/.03)*(1-flat); lum=np.clip(lum,.04,1.12); silver=np.stack([lum*.965,lum*.98,lum*1.02],-1)
    # a little of the blue room in the shadow side
    silver+=np.stack([-.02*(lum<.4),0*lum,.05*(1-smooth(.1,.5,lum))],-1)
    out=np.zeros((n,n,3)); M=r.mat[...,None]
    out=np.where(M==SIL,silver,out); out=np.where(M==DARK,silver*np.array([.20,.24,.34]),out)
    streak=np.exp(-((xx*.80+yy*.42+.20)/.17)**2)*.62+np.exp(-((xx-.42)**2*1.4+(yy-.46)**2)/.09)*.55+np.exp(-((xx+.40)**2+(yy+.42)**2)/.10)*.40
    ins=(1-r.edge)
    glow=np.clip(.02+streak*.80+.10*(-yy)+.018*noise(n,1.2,30),0,1)[...,None]
    en=r.deep*(1-glow)+r.light*glow; en=en*(1-.42*ins[...,None]**2)+np.clip(k,0,1)[...,None]*.75+np.clip(-k,0,1)[...,None]*r.light*.35
    L=r.lit[...,None]; en=en+L*np.array([.05,.50,.92])+np.clip(L-.62,0,1)*np.array([.75,.75,.25]); out=np.where(M==ENA,en,out)
    low=np.exp(-((nx+light[0]*.5)**2+(ny+light[1]*.5)**2)/.09); fk=np.clip(.20+k*.75+.12*side-.35*ins*0+.62*low+.18*(yy*0),0,1)[...,None]; gm=r.deep*(1-fk)+r.light*fk; gm=gm*(1-.35*np.clip(ins-.35,0,1)[...,None])+(spec*.85+np.clip(k-.5,0,1)*.7)[...,None]; out=np.where(M==GEM,gm,out)
    le=r.deep*(.9+.30*glow+.05*noise(n,1.1,1.1)[...,None])+np.clip(k,-.4,1)[...,None]*.42; out=np.where(M==LEA,le,out)
    out=out*np.where((M==GEM),.45+.55*ao[...,None],ao[...,None])
    a=solid.astype(np.float32)
    if thick:
        px=int(thick/PX); body=np.zeros_like(a); tone=np.zeros_like(a)
        for i in range(px,0,-1):
            m=np.zeros_like(solid); m[i:]=solid[:-i]; body[m]=1; tone[m]=.16+.40*(1-i/px)+.10*np.sin(i*1.05)
        tone=np.clip(tone+.34*np.exp(-((xx+.35)/.10)**2)+.28*np.exp(-((xx-.42)/.07)**2)+noise(n,.8,20)*.012,.05,1); sidec=np.stack([tone*.93,tone*.97,tone*1.05],-1)
        out=np.where(solid[...,None],out,sidec); a=np.maximum(a,body)
    # the thin dark line round every piece in the set
    rim=ndi.binary_dilation(a>0,iterations=3); out=np.where((a>0)[...,None],out,np.array([.03,.05,.09])); a=rim.astype(np.float32)
    return np.concatenate([np.clip(out,0,1),a[...,None]],-1)
def picture(x):
    a=x[...,3:]; p=x[...,:3]*a; p=p.reshape(N,SS,N,SS,3).mean((1,3)); a=a.reshape(N,SS,N,SS,1).mean((1,3)); p=p/np.maximum(a,1e-4)
    return Image.fromarray((np.concatenate([p,a],-1)*255).round().astype(np.uint8),'RGBA')
def finish(im,out,size=None,q=88):
    im=im.crop(im.getchannel('A').point(lambda v:255 if v>24 else 0).getbbox())
    if size: k=size/max(im.size); im=im.resize((round(im.width*k),round(im.height*k)),Image.LANCZOS)
    im=im.filter(ImageFilter.UnsharpMask(1.0,55,0)); im.save(out,quality=q,method=6); return im.size,os.path.getsize(out)
MOT=dict(jan=m_star,feb=m_heart,mar=m_club,apr=m_rain,may=m_bloom,jun=m_sun,jul=m_bolt,aug=m_wave,sep=m_peak,oct=m_flame,nov=m_leaf,dec=m_tree)
S=lambda *c:tuple(v/255 for v in c)
PAL=dict( # enamel deep, light, gem deep, light : all inside the program's blue family
 jan=(S(6,22,92),S(20,96,232),S(20,120,220),S(170,232,255)), feb=(S(4,18,88),S(16,84,232),S(16,78,226),S(150,212,255)),
 mar=(S(2,52,72),S(10,140,170),S(8,150,150),S(150,250,240)), apr=(S(8,44,82),S(50,130,200),S(30,130,210),S(180,235,255)),
 may=(S(6,34,110),S(40,130,240),S(60,150,230),S(200,240,255)), jun=(S(2,48,112),S(0,150,236),S(0,140,230),S(150,240,255)),
 jul=(S(3,14,64),S(16,78,222),S(10,130,255),S(150,230,255)), aug=(S(0,56,96),S(0,152,206),S(0,150,200),S(160,248,255)),
 sep=(S(10,26,66),S(54,104,178),S(80,150,210),S(215,242,255)), oct=(S(6,8,44),S(24,44,160),S(0,110,240),S(130,220,255)),
 nov=(S(0,40,62),S(16,112,150),S(10,120,170),S(140,225,245)), dec=(S(0,46,66),S(6,122,156),S(60,170,220),S(220,248,255)))
