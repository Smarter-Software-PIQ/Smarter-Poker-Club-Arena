from art import *
def shield(k):
    if k==0: return mirror(bez(((0,1),(.2,.9),(.45,.82),(.8,.86)),((.8,.86),(.72,.6),(.86,.4),(.88,.1)),((.88,.1),(.88,-.45),(.4,-.75),(0,-1))))
    if k==1: return mirror([(0,.96),(.42,.86),(.86,.9),(.88,-.18),(.62,-.6),(0,-1)])
    if k==2: return mirror(bez(((0,.86),(.3,1.0),(.62,.98),(.86,.7)),((.86,.7),(.78,.3),(.98,-.1),(.72,-.45)),((.72,-.45),(.5,-.72),(.2,-.8),(0,-1))))
    if k==3: return polar(lambda t:.93/max(abs(math.cos((t+math.pi/6)%(math.pi/3)-math.pi/6)),.001)*.98*.94)
def badge(m,i):
    r=Relief(); e0,e1,g0,g1=PAL[m]; o=shield(i%4)
    r.add(o,0,'chisel',.068,.075); r.add(o.buffer(-.068),.06,'chisel',.2,-.16) if 0 else None; r.add(o.buffer(-.085),.05,'bevel',.04,.03); 
    r.add(o.buffer(-.125),.045,'flat',mat='silver',col=(.2,.23,.3),rgh=.4)
    r.add(o.buffer(-.145),.035,'bevel',.03,.012,'enamel',(e0,e1))
    inner=o.buffer(-.16); q=i%4
    if q==0: lit=[ring(Point(0,.04).buffer(v,quad_segs=48),.014) for v in(.70,)]+[rot(LineString([(0,.2),(0,1.3)]).buffer(.006),a,(0,.04)) for a in range(0,360,30)]
    elif q==1: lit=[LineString([(x,-.28-j*.13+.055*math.sin(x*7+j*1.4)) for x in np.linspace(-1,1,90)]).buffer(.012-.002*j) for j in range(5)]
    elif q==2: lit=[LineString([(-1.2,y),(1.2,y+.75)]).buffer(.009) for y in np.arange(-1.6,1,.21)]
    else: lit=[ring(A.scale(inner,v,v,origin=(0,0)),.012) for v in(.94,.84)]
    r.light_(unary_union(lit).intersection(inner),.8 if q!=2 else .6)
    r.motif(MOT[m](),lambda g:A.translate(A.scale(g,.6,.6,origin=(0,0)),0,.04),.05,t=.13,gem=(g0,g1))
    return r
def pin(m,i):
    r=Relief(); e0,e1,g0,g1=PAL[m]; c=lambda q:Point(0,0).buffer(q,quad_segs=64); k=i%4
    if k==0:
        r.add(c(.99),0,'bevel',.05,.075); 
        for j in range(8): r.add(rot(LineString([(0,0),(0,1.2)]).buffer(.16).intersection(c(.955)).difference(c(.80)),45*j),.08,'bevel',.02,.018,'enamel',(e0,e1))
    elif k==1:
        r.add(polar(lambda t:.93+.055*abs(math.cos(8*t))),0,'chisel',.045,.05)
        for j in range(16): r.add(A.translate(c(.05),.875*math.sin(j*math.pi/8+math.pi/16),.875*math.cos(j*math.pi/8+math.pi/16)),.05,'dome',.05,.05)
    elif k==2:
        r.add(c(.98),0,'bevel',.04,.06)
        for j in range(24): r.add(rot(leafshape(.17,.075),-90+12,(0,0)) if 0 else rot(A.translate(leafshape(.2,.085),0,.79),15*j),.06,'chisel',.04,.05)
    else:
        r.add(c(.99),0,'bevel',.05,.07); r.add(c(.93).difference(c(.80)),.05,'flat',mat='enamel',col=(e0,e1))
        for j in range(12): r.add(A.translate(rot(poly([(0,.075),(.05,0),(0,-.075),(-.05,0)]),-30*j),.865*math.sin(j*math.pi/6),.865*math.cos(j*math.pi/6)),.07,'chisel',.05,.05)
    r.add(c(.79),.06,'round',.05,.055); r.add(c(.715),.05,'flat',col=(.2,.23,.3),rgh=.4); r.add(c(.695),.04,'bevel',.03,.012,'enamel',(e0,e1))
    r.light_(ring(c(.60),.008),.45); r.motif(MOT[m](),lambda g:A.scale(g,.52,.52,origin=(0,0)),.05,t=.12,gem=(g0,g1),mat='gem')
    return r
# The frame keeps crownframe.webp's exact opening (287 x 305, slices 119 40 38 42).
FW,FH=287,305
def fx(x): return (x-FW/2)/(FH/2)*.98
def fy(y): return (FH/2-y)/(FH/2)*.98
def frame(m,i):
    r=Relief(); e0,e1,g0,g1=PAL[m]
    rect=lambda x0,y0,x1,y1:box(fx(x0),fy(y1),fx(x1),fy(y0))
    def cham(b,c):
        x0,y0,x1,y1=b.bounds; return poly([(x0+c,y0),(x1-c,y0),(x1,y0+c),(x1,y1-c),(x1-c,y1),(x0+c,y1),(x0,y1-c),(x0,y0+c)])
    out=rect(1,83,286,304); hole=rect(37,115,250,271); o=cham(out,.17); h=cham(hole,.05)
    if i%3==1: o=out.buffer(-.16).buffer(.16,quad_segs=24)
    if i%3==2: o=out.difference(unary_union([Point(x,y).buffer(.13) for x in(out.bounds[0],out.bounds[2]) for y in(out.bounds[1],out.bounds[3])]))
    body=o.difference(h); r.add(body,0,'round',.035,.06)
    ch=o.buffer(-.055).difference(h.buffer(.055)); 
    cor=unary_union([Point(x,y).buffer(.27) for x in(out.bounds[0],out.bounds[2]) for y in(out.bounds[1],out.bounds[3])])
    r.add(ch.difference(cor),.045,'bevel',.02,.012,'enamel',(e0,e1))
    for x in(20,267):
        for y in(101,286):
            q=fit(star(4,1,.55,math.pi/4 if i%2 else 0),.10,fx(x),fy(y)); r.add(q,.06,'chisel',.06,.06)
    cx,cy=fx(143.5),fy(55); base=poly([(cx-.33,fy(113)),(cx+.33,fy(113)),(cx+.24,fy(86)),(cx-.24,fy(86))])
    r.add(base.buffer(.02),.05,'bevel',.04,.07); 
    k=i%3
    halo=Point(cx,cy).buffer(.345,quad_segs=48) if k==0 else A.translate(A.scale(polar(lambda t:.9+.08*math.cos(8*t)),.36,.36,origin=(0,0)),cx,cy) if k==1 else A.translate(rot(poly([(.36*math.sin(a*math.pi/4),.36*math.cos(a*math.pi/4)) for a in range(8)]),22.5),cx,cy)
    r.add(halo,.08,'round',.06,.07); r.add(halo.buffer(-.055),.11,'bevel',.02,.01,'enamel',(e0,e1))
    r.motif(MOT[m](),lambda g:A.translate(A.scale(g,.262,.262,origin=(0,0)),cx,cy),.12,t=.08,gem=(g0,g1))
    return r
# Card back: the flat table print and the deck icon share one drawing.
def cardback(m,i):
    r=Relief(); e0,e1,g0,g1=PAL[m]; c=box(-.66,-.99,.66,.99); rr=lambda g,q:g.buffer(-q).buffer(q,quad_segs=16)
    r.add(rr(c,.09),0,'round',.03,.05); r.add(rr(c.buffer(-.05),.06),.03,'bevel',.02,.01,'enamel',(e0,e1),rgh=.34)
    inn=c.buffer(-.105); r.add(ring(rr(inn,.05),.022),.04,'round',.011,.02)
    k=i%4; fld=c.buffer(-.13); art=[]
    if k==0: art=[ring(rot(box(-q,-q,q,q),45),.022 if j%2 else .012) for j,q in enumerate((.40,.47,.64,.71,.88,.95,1.12))]+[LineString([(-.7,y),(.7,y)]).buffer(.007) for y in(-.52,.52)]
    elif k==1: art=[ring(A.translate(polar(lambda t:q*(1+.06*math.cos(12*t))),0,0),.02 if j%2 else .012) for j,q in enumerate((.50,.57,.70,.77,.90,.97,1.1))]
    elif k==2: art=[LineString([(x+.09*math.sin(y*7),y) for y in np.linspace(-1,1,80)]).buffer(.012 if round(x*10)%2 else .008) for x in np.arange(-.6,.61,.1)]
    else: art=[LineString([(0,0),(1.5*math.sin(a),1.5*math.cos(a))]).buffer(.013 if round(a*18/math.pi)%3==0 else .007) for a in np.arange(0,2*math.pi,math.pi/18)]
    disc=Point(0,0).buffer(.42,quad_segs=64)
    r.add(unary_union(art).intersection(fld).difference(disc.buffer(.03)),.04,'round',.009,.016)
    mini=MOT[m]()
    for sx in(-1,1):
        for sy in(-1,1):
            q=Point(sx*.43,sy*.76).buffer(.135); r.add(q,.045,'bevel',.02,.012,'enamel',(e0,e1)); r.add(ring(q,.014),.045,'round',.007,.014)
            r.motif(mini,lambda g:A.translate(A.scale(g,.085,.085*sy,origin=(0,0)),sx*.43,sy*.76),.05,t=.03,gem=(g0,g1))
    r.add(disc,.045,'round',.035,.045); r.add(disc.buffer(-.04),.06,'bevel',.02,.01,'enamel',(e0,e1))
    r.light_(ring(disc.buffer(-.08),.008),.4); r.motif(mini,lambda g:A.scale(g,.31,.31,origin=(0,0)),.07,t=.10,gem=(g0,g1))
    return r
