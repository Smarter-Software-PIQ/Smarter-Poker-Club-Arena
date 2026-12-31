import sys; from items import *
MON=list(MOT)
def persp(im,quad,size):
    """Draws im onto the four corners (tl,tr,br,bl)."""
    w,h=im.size; src=[(0,0),(w,0),(w,h),(0,h)]; A_=[]; B=[]
    for (x,y),(u,v) in zip(quad,src): A_+=[[x,y,1,0,0,0,-u*x,-u*y],[0,0,0,x,y,1,-v*x,-v*y]]; B+=[u,v]
    return im.transform(size,Image.PERSPECTIVE,np.linalg.solve(np.array(A_,float),np.array(B,float)),Image.BICUBIC)
def flat(m,i): 
    im=picture(shade(cardback(m,i),relief=.9)); return im.crop(im.getchannel('A').point(lambda v:255 if v>128 else 0).getbbox())
def shadow(im,d=10,a=150):
    s=Image.new('RGBA',im.size,(2,6,16,0)); s.putalpha(im.getchannel('A').filter(ImageFilter.GaussianBlur(d)).point(lambda v:v*a//255)); return s
def deck(m,i,out):
    f=flat(m,i); f.save('/tmp/flat_%s.png'%out); W=760; cv=Image.new('RGBA',(W,W),(0,0,0,0))
    if i%2==0:
        def card(k,ang,x,y,dim=1):
            c=f.resize((round(f.width*k),round(f.height*k)),Image.LANCZOS)
            if dim<1: r,g,b,a=c.split(); c=Image.merge('RGBA',[q.point(lambda v:int(v*dim)) for q in(r,g,b)]+[a])
            l=Image.new('RGBA',(W,W),(0,0,0,0)); l.paste(c,((W-c.width)//2+x,(W-c.height)//2+y)); return l.rotate(ang,Image.BICUBIC,translate=None)
        back=card(.98,11,-92,-26,.62); front=card(1.06,-7,58,14)
        for l in(back,front):
            e=Image.new('RGBA',(W,W),(0,0,0,0))
            for j in range(5,0,-1): e.alpha_composite(tint(l,(40+j*14,)*3),(0,j))
            if l is front: sh=shadow(front,14,190); sh.putalpha(Image.fromarray(np.minimum(np.asarray(sh.getchannel('A')),np.asarray(back.getchannel('A'))))); cv.alpha_composite(sh)
            cv.alpha_composite(e); cv.alpha_composite(l)
    else:
        q=[(214,62),(676,118),(538,612),(66,520)] if i%4==1 else [(300,60),(690,196),(470,640),(70,470)]
        lay=persp(f,q,(W,W)); a=np.asarray(lay.getchannel('A')); ys,xs=np.mgrid[0:W,0:W]
        for j in range(74,0,-1):
            v=.30+.34*(1-j/74)+.15*math.sin(j*1.05); g=np.clip(v+.30*np.exp(-((xs-q[3][0]-70)/26.)**2)+.34*np.exp(-((xs-q[2][0]-20)/22.)**2)-.12*(xs>q[2][0]),.06,1)
            c=np.stack([g*236,g*243,g*255,a],-1).clip(0,255).astype(np.uint8); cv.alpha_composite(Image.fromarray(c,'RGBA'),(0,j))
        cv.alpha_composite(lay)
    return finish(cv,'out/%s.webp'%out,290)
def tint(l,c): s=Image.new('RGBA',l.size,c+(0,)); s.putalpha(l.getchannel('A')); return s
def one(m,k):
    i=MON.index(m); out='m27%02d%s'%(i+1,k)
    if k=='deck': return out,deck(m,i,out)
    if k=='frame':
        im=picture(shade(frame(m,i))); s=FH/.98/2*2.12/N; w=round(N*s); im=im.resize((w,w),Image.LANCZOS); x,y=round((w-FW)/2),round((w-FH)/2)
        im=im.crop((x,y,x+FW,y+FH)).filter(ImageFilter.UnsharpMask(1.0,55,0)); p='out/%s.webp'%out; im.save(p,quality=88,method=6); return out,im.size,os.path.getsize(p)
    return out,finish(picture(shade({'badge':badge,'pin':pin}[k](m,i),thick=.05 if k=='pin' else .035)),'out/%s.webp'%out,300 if k=='badge' else 292)
if __name__=='__main__':
    os.makedirs('out',exist_ok=True)
    for a in sys.argv[1:]: print(*one(*a.split(':')),flush=True)
