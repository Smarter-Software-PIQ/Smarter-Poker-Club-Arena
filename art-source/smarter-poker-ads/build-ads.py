"""Builds the lobby's Smarter.Poker ads (1600x400 WebP) from World Hub's own art.

Usage: python3 build-ads.py <folder with the World Hub art> <output folder>
Needs Pillow, NumPy and google-chrome. Sources, in Smarter-Poker-World-Hub/public:
cards/*.webp,
assets/video-library/mast/video-library-mast-v1.webp (as video-mast.webp) and
images/magazine/covers/2026-12-step-inside-web.jpg (as mag.jpg).
"""
import base64, io, pathlib, subprocess, sys, tempfile
import numpy as np
from PIL import Image

src, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)

# name: (art, crop box as fractions, art width px, title, line, button)
ADS = {
    'daily-trivia': ('trivia.webp', (.04, .33, .96, .80), 760, 'Daily Trivia', 'Test Your Poker Knowledge', 'Play Now'),
    'magazine': ('mag.jpg', None, 0, 'Poker Magazine', 'Read The December Issue', 'Read Now'),
    'poker-near-me': ('poker-near-me.webp', (.04, .245, .96, .75), 760, 'Poker Near Me', 'Find Live Games And Events', 'Find A Game'),
    'training-games': ('training.webp', (.04, .10, .96, .57), 760, 'Training Games', 'Sharpen Every Part Of Your Game', 'Start Training'),
    'bankroll-manager': ('bankroll-manager.webp', (.04, .30, .96, .75), 700, 'Bankroll Manager', 'Track Every Session And Result', 'Track Results'),
    'personal-assistant': ('personal-assistant.webp', (.13, .285, .87, .70), 510, 'Personal Assistant', 'Your Own Poker Assistant', 'Meet Yours'),
    'breaking-news': ('news.webp', (.04, .25, .96, .78), 740, 'Breaking News', 'Follow The Poker World', 'Read News'),
    'social-media': ('social-media.webp', (.04, .25, .96, .80), 720, 'Social Media', 'Connect With Poker Players', 'Join In'),
    'video-library': ('video-mast.webp', (.0, .10, 1, .96), 760, 'Video Library', 'Watch Strategy And Big Hands', 'Watch Now'),
}


def to_blue(im):
    """Smarter.Poker uses no green or yellow: every warm or green hue becomes its blue."""
    hsv = np.array(im.convert('HSV'))
    h = hsv[..., 0].astype(int)
    hsv[..., 0] = np.where((h < 131) | (h > 200), 151, h)
    return Image.fromarray(hsv, 'HSV').convert('RGB')


def uri(im):
    b = io.BytesIO()
    im.save(b, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(b.getvalue()).decode()


PAGE = """<meta charset=utf-8><style>
*{box-sizing:border-box;margin:0}body{width:1600px;height:400px;overflow:hidden;background:#020812}
.ad{position:relative;width:1600px;height:400px;overflow:hidden;
 background:radial-gradient(ellipse at 20%% 0,#0d3e78,transparent 60%%),linear-gradient(100deg,#04152c,#020812 70%%)}
.art{position:absolute;right:0;top:0;height:400px;object-fit:cover;
 -webkit-mask:linear-gradient(90deg,transparent,#000 24%%)}
.cover{position:absolute;right:150px;top:22px;height:440px;border:3px solid #c6d4e0;border-radius:6px;
 transform:rotate(5deg);box-shadow:-26px 14px 60px #1e8cff99,0 0 0 1px #000}
.back{position:absolute;right:0;top:-330px;width:900px;opacity:.5;filter:blur(7px);
 -webkit-mask:linear-gradient(90deg,transparent,#000 40%%)}
.copy{position:absolute;left:56px;top:0;height:400px;width:1000px;display:flex;flex-direction:column;justify-content:center}
h1{font:italic 900 122px/1 'Roboto';font-stretch:75%%;letter-spacing:-2px;text-transform:uppercase;white-space:nowrap;
 padding:0 14px 4px 0;background:linear-gradient(#fff 22%%,#d5e0ea 46%%,#7f93a6 54%%,#eef5fb 88%%);
 -webkit-background-clip:text;color:transparent;filter:drop-shadow(0 4px 2px #000) drop-shadow(0 0 18px #1478ff99);align-self:flex-start}
p{font:700 56px/1.15 'Roboto';font-stretch:75%%;color:#bfe6ff;margin:6px 0 20px;white-space:nowrap;text-shadow:0 3px 5px #000,0 0 14px #000}
b{align-self:flex-start;font:800 50px/1 'Roboto';font-stretch:75%%;color:#fff;padding:15px 34px 17px;border-radius:12px;
 border:3px solid #cfe2f2;background:linear-gradient(#2c86ff,#0044bb 55%%,#00296f);box-shadow:inset 0 2px 5px #9fd4ff,0 4px 14px #000}
.rim{position:absolute;inset:0;border:7px solid;border-image:linear-gradient(120deg,#f3f8fc,#6d7f90 20%%,#dfe9f1 38%%,#4f6172 58%%,#eef4f9 78%%,#73869a) 1;box-shadow:inset 0 0 0 2px #02101f}
</style><div class=ad>%s<div class=copy><h1>%s</h1><p>%s</p><b>%s</b></div><div class=rim></div></div>"""

for name, (art, box, width, title, line, button) in ADS.items():
    im = Image.open(src / art).convert('RGB')
    if box:
        w, h = im.size
        im = im.crop((int(box[0] * w), int(box[1] * h), int(box[2] * w), int(box[3] * h)))
        pic = f'<img class=art style="width:{width}px" src="{uri(to_blue(im))}">'
    else:
        cover = uri(im)
        pic = f'<img class=back src="{cover}"><img class=cover src="{cover}">'
    with tempfile.TemporaryDirectory() as tmp:
        page, shot = pathlib.Path(tmp, 'ad.html'), pathlib.Path(tmp, 'ad.png')
        page.write_text(PAGE % (pic, title, line, button))
        subprocess.run(['google-chrome', '--headless=new', '--no-sandbox', '--hide-scrollbars', '--window-size=1600,400',
                        f'--screenshot={shot}', page.as_uri()], check=True, capture_output=True)
        Image.open(shot).convert('RGB').crop((0, 0, 1600, 400)).save(out / f'{name}.webp', quality=82, method=6)
